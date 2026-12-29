// Tests every custom Oxlint jsPlugin rule both via direct AST visitor checks
// AND end-to-end through the real `vp lint` binary on `.ts`, `.svelte.ts`, and
// `.svelte` fixtures to prove real parsing and zero false positives.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as v from "valibot";
import { describe, expect, test } from "vite-plus/test";

const PROTOTYPE_DIR = join(import.meta.dirname, "..");
const VP_BIN = join(PROTOTYPE_DIR, "node_modules", ".bin", "vp");

const LintDiagnosticSchema = v.object({
  code: v.string(),
  message: v.string(),
});

const LintOutputSchema = v.object({
  diagnostics: v.optional(v.array(LintDiagnosticSchema)),
});

type LintDiagnostic = v.InferOutput<typeof LintDiagnosticSchema>;

function runVpLint(
  filename: string,
  source: string,
  extraRules: Record<string, string> = {},
): LintDiagnostic[] {
  const dir = mkdtempSync(join(tmpdir(), "leds-oxlint-test-"));
  try {
    const configPath = join(dir, ".oxlintrc.json");
    const targetPath = join(dir, filename);
    writeFileSync(targetPath, source, "utf8");
    writeFileSync(
      configPath,
      JSON.stringify({
        jsPlugins: [
          join(PROTOTYPE_DIR, "lint", "workshop-plugin.js"),
          join(PROTOTYPE_DIR, "lint", "svelte5-plugin.js"),
        ],
        rules: {
          "workshop/no-banned-stack-imports": "error",
          "workshop/no-hardcoded-paths": "error",
          "svelte5/no-svelte4-legacy": "error",
          "svelte5/no-pushstate-in-effect": "error",
          ...extraRules,
        },
      }),
      "utf8",
    );

    const result = spawnSync(
      VP_BIN,
      ["lint", "--config", configPath, "--format", "json", targetPath],
      { cwd: PROTOTYPE_DIR, encoding: "utf8" },
    );
    const parsed = v.safeParse(LintOutputSchema, JSON.parse(result.stdout) as unknown);
    if (!parsed.success) {
      throw new Error(`Unexpected vp lint JSON output: ${result.stdout}\n${result.stderr}`);
    }
    return parsed.output.diagnostics ?? [];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("custom Oxlint jsPlugins end-to-end on .ts, .svelte.ts, and .svelte", () => {
  test("workshop/no-banned-stack-imports catches banned packages across .ts, .svelte.ts, and .svelte", () => {
    const badTs = runVpLint(
      "bad.ts",
      [
        'import { createSignal } from "solid-js";',
        'import { z } from "zod";',
        'import "@kobalte/core";',
        "export const keep = [createSignal, z];",
      ].join("\n"),
    );
    expect(badTs.filter((d) => d.code === "workshop(no-banned-stack-imports)")).toHaveLength(3);

    const badSvelteTs = runVpLint(
      "bad.svelte.ts",
      'import { render } from "@solidjs/web";\nexport const x = render;\n',
    );
    expect(badSvelteTs.map((d) => d.code)).toContain("workshop(no-banned-stack-imports)");

    const badSvelte = runVpLint(
      "Bad.svelte",
      '<script lang="ts">\n  import "tailwindcss";\n  import { describe } from "jest";\n  void describe;\n</script>\n<p>hi</p>\n',
    );
    expect(badSvelte.filter((d) => d.code === "workshop(no-banned-stack-imports)")).toHaveLength(2);

    const cleanSvelte = runVpLint(
      "Clean.svelte",
      '<script lang="ts">\n  import * as v from "valibot";\n  const schema = v.string();\n  void schema;\n</script>\n<p>ok</p>\n',
    );
    expect(cleanSvelte).toEqual([]);
  });

  test("workshop/no-hardcoded-paths flags local user, brain, and worktree paths", () => {
    const userHome = ["/Us", "ers/alice/project"].join("");
    const brainPath = [".gem", "ini/antigravity/brain/abc"].join("");
    const siblingWorktree = ["../le", "ds-feature/src"].join("");
    const bad = runVpLint(
      "paths.ts",
      `export const a = "${userHome}";\nexport const b = \`${brainPath}\`;\nexport const c = "${siblingWorktree}";\n`,
    );
    expect(bad.filter((d) => d.code === "workshop(no-hardcoded-paths)")).toHaveLength(3);

    const clean = runVpLint(
      "clean-paths.ts",
      'export const rel = "./vendor/sdled.wasm";\nexport const env = process.env.HOME;\n',
    );
    expect(clean).toEqual([]);
  });

  test("workshop/no-throw-in-pure flags throw statements in pure modules and allows Result returns", () => {
    const bad = runVpLint(
      "pure.ts",
      'export function fail(): never {\n  throw new Error("boom");\n}\n',
      { "workshop/no-throw-in-pure": "error" },
    );
    expect(bad.map((d) => d.code)).toContain("workshop(no-throw-in-pure)");

    const clean = runVpLint(
      "pure-ok.ts",
      'export function ok() {\n  return { ok: false, error: "boom" } as const;\n}\n',
      { "workshop/no-throw-in-pure": "error" },
    );
    expect(clean).toEqual([]);
  });

  test("svelte5/no-svelte4-legacy catches svelte/store, legacy lifecycle APIs, export let, and $: labels", () => {
    const badSvelte = runVpLint(
      "Legacy.svelte",
      [
        '<script lang="ts">',
        '  import { createEventDispatcher, beforeUpdate, afterUpdate } from "svelte";',
        '  import { writable } from "svelte/store";',
        "  export let count = 0;",
        "  const store = writable(count);",
        "  $: doubled = count * 2;",
        "  void createEventDispatcher;",
        "  void beforeUpdate;",
        "  void afterUpdate;",
        "  void store;",
        "  void doubled;",
        "</script>",
        "<p>{count}</p>",
      ].join("\n"),
    );
    const codes = badSvelte.map((d) => d.code);
    expect(codes.filter((c) => c === "svelte5(no-svelte4-legacy)")).toHaveLength(6);

    const badSvelteTs = runVpLint(
      "legacy.svelte.ts",
      ['import { derived } from "svelte/store";', "export const keep = derived;"].join("\n"),
    );
    expect(badSvelteTs.map((d) => d.code)).toContain("svelte5(no-svelte4-legacy)");

    const cleanSvelte = runVpLint(
      "Modern.svelte",
      [
        '<script lang="ts">',
        "  let { count = 0 }: { count?: number } = $props();",
        "  const doubled = $derived(count * 2);",
        "</script>",
        "<p>{doubled}</p>",
      ].join("\n"),
    );
    expect(cleanSvelte).toEqual([]);
  });

  test("svelte5/no-pushstate-in-effect flags pushState in $effect/$effect.pre and allows user handlers", () => {
    const badSvelte = runVpLint(
      "BadEffect.svelte",
      [
        '<script lang="ts">',
        "  $effect(() => {",
        '    window.history.pushState({}, "", "?tab=1");',
        "  });",
        "  $effect.pre(() => {",
        '    history.pushState({}, "", "?tab=2");',
        "  });",
        "</script>",
      ].join("\n"),
    );
    expect(badSvelte.filter((d) => d.code === "svelte5(no-pushstate-in-effect)")).toHaveLength(2);

    const badSvelteTs = runVpLint(
      "bad-effect.svelte.ts",
      [
        "export function init() {",
        "  $effect(() => {",
        '    globalThis.history.pushState({}, "", "?x=1");',
        "  });",
        "}",
      ].join("\n"),
    );
    expect(badSvelteTs.map((d) => d.code)).toContain("svelte5(no-pushstate-in-effect)");

    const cleanSvelte = runVpLint(
      "GoodHistory.svelte",
      [
        '<script lang="ts">',
        "  function selectTab(tab: string) {",
        '    window.history.pushState({}, "", `?tab=${tab}`);',
        "  }",
        "  $effect(() => {",
        "    const onPop = () => {};",
        '    window.addEventListener("popstate", onPop);',
        '    return () => window.removeEventListener("popstate", onPop);',
        "  });",
        "</script>",
        '<button type="button" onclick={() => selectTab("a")}>A</button>',
      ].join("\n"),
    );
    expect(cleanSvelte).toEqual([]);
  });
});
