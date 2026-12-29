import { describe, expect, test } from "vite-plus/test";
import { createWorkshopApp } from "../server";
import {
  diffConfigs,
  isState,
  parseApiError,
  parseConfig,
  parseNamedPalettes,
  parsePlayRequest,
  parseRendering,
  parseScene,
  parseShowRequest,
  scaled,
  type Config,
} from "./service";

const SAMPLE_CONFIG: Config = {
  brightness: 255,
  front_led: 7,
  balance: [0.32, 0.54, 0.14],
  keep_read_minutes: 15,
  abandon_days: 3,
  colors: {
    error: "#FF0000",
    question: "#FF7000",
    stopped: "#0710EE",
    working: "#29EA18",
  },
  snake: {
    head: [1, 1, 1],
    gap: true,
    tail: 0.1,
    fade_out_ms: 200,
    step_ms: 100,
  },
};

describe("Valibot service boundary schemas", () => {
  test("validates state literals, configs, scenes, renderings, and palettes", () => {
    expect(isState("error")).toBe(true);
    expect(isState("idle")).toBe(false);

    expect(parseConfig(SAMPLE_CONFIG)).toEqual({ ok: true, value: SAMPLE_CONFIG });
    expect(parseConfig({ ...SAMPLE_CONFIG, colors: { error: "bad" } }).ok).toBe(false);

    const scene = { states: ["error", "working"], announce: "error", from: [] };
    expect(parseScene(scene)).toEqual({ ok: true, value: scene });
    expect(parseScene({ states: ["bogus"], announce: null, from: [] }).ok).toBe(false);

    const rendering = {
      slots: ["error"],
      lit: SAMPLE_CONFIG.colors,
      steps: [{ program: "off 200ms ease", ms: 200 }],
      steady: "#FF0000 ease",
      config: SAMPLE_CONFIG,
    };
    expect(parseRendering(rendering)).toEqual({ ok: true, value: rendering });
    expect(parseRendering({ ...rendering, steady: 42 }).ok).toBe(false);

    expect(parseNamedPalettes([{ name: "default", colors: SAMPLE_CONFIG.colors }]).ok).toBe(true);
    expect(parseNamedPalettes("not-an-array").ok).toBe(false);

    expect(parseShowRequest({ scene, seconds: 10 }).ok).toBe(true);
    expect(parseShowRequest({ scene, seconds: 0 }).ok).toBe(false);
    expect(parsePlayRequest({ program: "off", seconds: 5 }).ok).toBe(true);
    expect(parsePlayRequest({ program: 123, seconds: 5 }).ok).toBe(false);
    expect(parseApiError({ error: "Device missing" })).toBe("Device missing");
    expect(parseApiError({ message: "nope" })).toBeNull();
  });

  test("scales hex colors cleanly without overflowing channels", () => {
    expect(scaled("#FF8040", 0.5)).toBe("#804020");
    expect(scaled("#FF8040", 2)).toBe("#FFFF80");
    expect(scaled("#FF8040", 0)).toBe("#000000");
  });

  test("computes concise human-readable diffs between saved and draft configs", () => {
    expect(diffConfigs(SAMPLE_CONFIG, SAMPLE_CONFIG)).toEqual([]);
    const modified: Config = {
      ...SAMPLE_CONFIG,
      brightness: 180,
      front_led: 0,
      colors: { ...SAMPLE_CONFIG.colors, error: "#FF0060" },
      snake: { ...SAMPLE_CONFIG.snake, gap: false, step_ms: 140 },
    };
    expect(diffConfigs(SAMPLE_CONFIG, modified)).toEqual([
      { label: "Overall brightness", saved: "255", current: "180" },
      { label: "Front LED", saved: "LED 7", current: "LED 0" },
      { label: "Color · error", saved: "#FF0000", current: "#FF0060" },
      { label: "Head–tail gap", saved: "On", current: "Off" },
      { label: "Step pace", saved: "100 ms", current: "140 ms" },
    ]);
  });

  test("Hono API rejects malformed requests with HTTP 400", async () => {
    const app = createWorkshopApp(() => Promise.resolve("[]"));
    const badShow = await app.request("/api/show", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scene: { states: [], announce: null, from: [] }, seconds: -1 }),
    });
    expect(badShow.status).toBe(400);

    const badPlay = await app.request("/api/play", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ program: 99, seconds: 10 }),
    });
    expect(badPlay.status).toBe(400);
  });
});
