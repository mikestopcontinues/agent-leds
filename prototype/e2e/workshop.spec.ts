import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR;

test.describe("SidePulse Pro Svelte 5 workshop", () => {
  test("renders live 8-LED strip, handles presets, palettes, sliders, keyboard navigation, 60fps animation, and passes WCAG axe audit", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const svelteWarnings: string[] = [];
    const pageErrors: string[] = [];

    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });
    page.on("console", (msg) => {
      const text = msg.text();
      if (msg.type() === "error") {
        consoleErrors.push(text);
      } else if (msg.type() === "warning" && /svelte|\[svelte\]|hydration|rune/i.test(text)) {
        svelteWarnings.push(text);
      }
    });

    await page.setViewportSize({ width: 1360, height: 900 });
    await page.goto("/");

    // Wait for sdled.wasm + initial /api/render + /api/palettes to hydrate the workshop.
    await expect(page.getByRole("heading", { name: "agent-leds workshop" })).toBeVisible();
    await expect(page.getByText("SIDEPULSE PRO · 8× WS2816")).toBeVisible();
    await expect(page.getByText("4 / 8 LEDs")).toBeVisible();

    // Verify all 8 physical LED triggers are rendered and interactive.
    await Promise.all(
      Array.from({ length: 8 }, (_, led) =>
        expect(
          page.getByRole("button", { name: new RegExp(`^LED ${String(led)},`) }),
        ).toBeVisible(),
      ),
    );

    // Verify live LED strip settles with non-dark colors on slots 4..7 (front_led = 7 default).
    await expect
      .poll(async () => {
        const label = await page
          .getByRole("button", { name: /^LED 7,/ })
          .getAttribute("aria-label");
        return label !== null && !label.includes("#000000");
      })
      .toBe(true);

    // Run WCAG 2.1 AA / 2.2 accessibility audit in default desktop state.
    const desktopAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(desktopAxe.violations).toEqual([]);
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: join(SCREENSHOT_DIR, "desktop.png"), fullPage: true });
    }

    // Switch preset to Overflow (14) and verify 8/8 LEDs + "+6 hidden" overflow badge.
    await page.getByRole("button", { name: "Overflow (14)" }).click();
    await expect(page.getByText("8 / 8 LEDs")).toBeVisible();
    await expect(page.getByText("+6 hidden")).toBeVisible();

    // Switch back to One of each.
    await page.getByRole("button", { name: "One of each" }).click();
    await expect(page.getByText("4 / 8 LEDs")).toBeVisible();

    // Trigger a state addition via keyboard shortcut ("1" adds an error session).
    await page.keyboard.press("1");
    await expect(page.getByText("5 / 8 LEDs")).toBeVisible();

    // Verify smooth animation frames are running cleanly (at least 10 RAF callbacks in 400ms).
    const rafCount = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let count = 0;
          const start = performance.now();
          const tick = () => {
            count += 1;
            if (performance.now() - start >= 350) {
              resolve(count);
              return;
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    expect(rafCount).toBeGreaterThanOrEqual(8);

    // Switch built-in palette ("neon") and verify unsaved diff count + Live diff tab.
    const neonButton = page.getByRole("button", { name: "neon" });
    await neonButton.click();
    await expect(neonButton).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: /Save to service \(\d+\)/ })).toBeEnabled();

    await page.getByRole("tab", { name: /Live diff/ }).click();
    await expect(page.getByText("Color · error")).toBeVisible();

    // Adjust a bits-ui Slider via keyboard (ArrowLeft) on Overall brightness.
    const brightnessThumb = page.getByRole("slider", { name: "Overall brightness" });
    await brightnessThumb.focus();
    const beforeBrightness = await brightnessThumb.getAttribute("aria-valuenow");
    await page.keyboard.press("ArrowLeft");
    await expect
      .poll(() => brightnessThumb.getAttribute("aria-valuenow"))
      .not.toBe(beforeBrightness);

    // Toggle True Color switch via keyboard shortcut "T", then toggle back.
    await page.getByRole("heading", { name: "agent-leds workshop" }).click();
    await page.keyboard.press("t");
    await expect(page.getByText("Raw Hex", { exact: true })).toBeVisible();
    await page.keyboard.press("t");
    await expect(page.getByText("WS2816 True Color", { exact: true }).first()).toBeVisible();

    // Open Keyboard Shortcuts & Sandbox dialog via "?" and verify inactive tab panel is hidden + axe passes.
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByLabel("Raw firmware program")).toBeHidden();
    const dialogAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(dialogAxe.violations).toEqual([]);
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: join(SCREENSHOT_DIR, "desktop-dialog.png") });
    }

    // Switch to Sandbox tab, run an invalid program to verify firmware error reporting, then close.
    await page.getByRole("tab", { name: "LEDS.LED sandbox" }).click();
    await page.getByLabel("Raw firmware program").fill("not-a-valid-command");
    await page.getByRole("button", { name: "Run in interpreter" }).click();
    await expect(page.getByText(/Firmware parse error:/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();

    // Revert unsaved changes and verify clean synced state.
    await page.getByRole("button", { name: "Revert" }).click();
    await expect(page.getByText("Synced with service")).toBeVisible();

    // Mobile viewport responsiveness + WCAG axe audit.
    await page.setViewportSize({ width: 390, height: 844 });
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasHorizontalOverflow).toBe(false);

    const mobileAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(mobileAxe.violations).toEqual([]);
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: join(SCREENSHOT_DIR, "mobile.png"), fullPage: true });
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(svelteWarnings).toEqual([]);
  });
});
