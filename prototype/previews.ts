// Draws the README's previews: small animated WebP strips of what the card
// shows, rendered by the `agent-leds` on the PATH and run through the
// firmware's own interpreter, as the workshop does. Run `pnpm run previews`
// after a change to rendering, the default settings or the palettes.

import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MODEL, appearance, type RGB } from "./src/color";
import { Engine, LED_COUNT } from "./src/engine";
import {
  parseNamedPalettes,
  parseRendering,
  type Config,
  type Rendering,
  type Scene,
  type State,
} from "./src/service";

const OUT = join(import.meta.dirname, "../docs/previews");
/** Pixels per point: the images are drawn at twice the size they are shown. */
const SCALE = 2;
const LIGHT = 22 * SCALE;
const GAP = 10 * SCALE;
const PAD = 9 * SCALE;
const WIDTH = LED_COUNT * LIGHT + (LED_COUNT - 1) * GAP + 2 * PAD;
const HEIGHT = LIGHT + 2 * PAD;
const FRAME_MS = 40;
const BACKGROUND = 0.006;
const UNLIT = 0.012;

function exec(command: string, args: string[], stdin = ""): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        const message = Buffer.concat(stderr).toString("utf8").trim();
        reject(new Error(`${command} failed: ${message || String(code)}`));
        return;
      }
      resolvePromise(Buffer.concat(stdout).toString("utf8"));
    });

    child.stdin.end(stdin);
  });
}

async function render(scene: Scene): Promise<Rendering> {
  const output = await exec("agent-leds", ["render"], JSON.stringify(scene));
  const parsed = parseRendering(JSON.parse(output) as unknown);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

const decode = (value: number) =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const encode = (value: number) =>
  value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;

/** How much of a rounded square of `size` at (x, y) covers the pixel at (px, py), with soft edges. */
function covered(
  px: number,
  py: number,
  x: number,
  y: number,
  size: number,
  radius: number,
): number {
  const dx = Math.max(Math.abs(px - (x + size / 2)) - (size / 2 - radius), 0);
  const dy = Math.max(Math.abs(py - (y + size / 2)) - (size / 2 - radius), 0);
  return Math.min(1, Math.max(0, radius - Math.hypot(dx, dy) + 0.5));
}

/** Per light, how much of each pixel its face covers. */
const faces = Array.from({ length: LED_COUNT }, (_unused, led) => {
  const x = PAD + led * (LIGHT + GAP);
  return Float32Array.from({ length: WIDTH * HEIGHT }, (_pixel, at) =>
    covered((at % WIDTH) + 0.5, Math.floor(at / WIDTH) + 0.5, x, PAD, LIGHT, 4 * SCALE),
  );
});

/** How much of the card covers a pixel: its rounded corners are left clear. */
function rounded(at: number): number {
  const px = (at % WIDTH) + 0.5;
  const py = Math.floor(at / WIDTH) + 0.5;
  const radius = 8 * SCALE;
  const dx = Math.max(Math.abs(px - WIDTH / 2) - (WIDTH / 2 - radius), 0);
  const dy = Math.max(Math.abs(py - HEIGHT / 2) - (HEIGHT / 2 - radius), 0);
  return Math.min(1, Math.max(0, radius - Math.hypot(dx, dy) + 0.5));
}

/** One frame as RGBA bytes, from the value of each light. */
function draw(frame: RGB[]): Uint8Array {
  const light = frame.map((rgb) => appearance(rgb, DEFAULT_MODEL, "srgb").map(decode));
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let at = 0; at < WIDTH * HEIGHT; at++) {
    const value: [number, number, number] = [BACKGROUND, BACKGROUND, BACKGROUND];
    for (let led = 0; led < LED_COUNT; led++) {
      const face = faces[led]?.[at] ?? 0;
      const shown = light[led];
      if (!shown) continue;
      for (let channel = 0; channel < 3; channel++) {
        value[channel] =
          (value[channel] ?? 0) + face * Math.max(shown[channel] ?? 0, UNLIT - BACKGROUND);
      }
    }
    for (let channel = 0; channel < 3; channel++) {
      pixels[at * 4 + channel] = Math.round(Math.min(1, encode(value[channel] ?? 0)) * 255);
    }
    pixels[at * 4 + 3] = Math.round(rounded(at) * 255);
  }
  return pixels;
}

function pam(pixels: Uint8Array): Uint8Array {
  const header = `P7\nWIDTH ${WIDTH}\nHEIGHT ${HEIGHT}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`;
  return new Uint8Array([...new TextEncoder().encode(header), ...pixels]);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.compare(a, b) === 0;
}

/** Writes frames, each shown for its duration, as an animated WebP that loops. */
async function animate(name: string, frames: { pixels: Uint8Array; ms: number }[]): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "agent-leds-previews-"));
  const files = frames.map((frame, index) => ({
    file: join(folder, `${String(index)}.pam`),
    frame,
  }));
  await Promise.all(files.map(({ file, frame }) => writeFile(file, pam(frame.pixels))));
  const args = ["-loop", "0", "-min_size"];
  for (const { file, frame } of files) {
    args.push("-lossy", "-q", "75", "-m", "6", "-d", String(frame.ms), file);
  }
  await exec("img2webp", [...args, "-o", join(OUT, `${name}.webp`)]);
  await rm(folder, { recursive: true });
}

async function still(name: string, pixels: Uint8Array): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "agent-leds-previews-"));
  const file = join(folder, "frame.pam");
  await writeFile(file, pam(pixels));
  await exec("cwebp", ["-quiet", "-lossless", "-z", "9", file, "-o", join(OUT, `${name}.webp`)]);
  await rm(folder, { recursive: true });
}

const wasmBytes = await readFile(join(import.meta.dirname, "vendor", "sdled.wasm"));
const engine = await Engine.load(wasmBytes);

/** The frames of a change: the old queue held, the change as the service writes it, then the new queue held. */
async function change(from: State[], to: State[], announce: State | null, config: Config) {
  const before = await render({ states: from, announce: null, from: [], config });
  const after = await render({ states: to, announce, from, config });
  const programs = [
    { program: before.steady, ms: 900 },
    ...after.steps,
    { program: after.steady, ms: 1600 },
  ];
  const frames: { pixels: Uint8Array; ms: number }[] = [];
  let start = 0;
  for (const { program, ms } of programs) {
    const parsed = engine.parse(program, start);
    if (!parsed.ok) throw new Error(`the firmware refused a program: ${parsed.error}`);
    for (let at = start; at < start + ms; at += FRAME_MS) {
      const pixels = draw(engine.step(at));
      const last = frames.at(-1);
      if (last && sameBytes(last.pixels, pixels)) last.ms += FRAME_MS;
      else frames.push({ pixels, ms: FRAME_MS });
    }
    start += ms;
  }
  return frames;
}

const defaults: Config = (await render({ states: [], announce: null, from: [] })).config;
await mkdir(OUT, { recursive: true });

const changes: [string, State[], State[], State | null][] = [
  ["stopped", ["working", "working"], ["stopped", "working", "working"], "stopped"],
  [
    "question",
    ["stopped", "working", "working"],
    ["question", "stopped", "working", "working"],
    "question",
  ],
  ["error", ["working", "working"], ["error", "working"], "error"],
  ["read", ["stopped", "working", "working"], ["working", "working"], null],
];
for (const [name, from, to, announce] of changes) {
  // oxlint-disable-next-line eslint/no-await-in-loop -- shares a stateful WASM Engine instance across frames
  const frames = await change(from, to, announce, defaults);
  // oxlint-disable-next-line eslint/no-await-in-loop -- write preview WebP sequentially to keep logs ordered
  await animate(name, frames);
  console.log(`${name}.webp`);
}

const palettesResult = parseNamedPalettes(
  JSON.parse(await exec("agent-leds", ["palette", "--json"])) as unknown,
);
if (!palettesResult.ok) throw new Error(palettesResult.error);
for (const palette of palettesResult.value) {
  // oxlint-disable-next-line eslint/no-await-in-loop -- shares a stateful WASM Engine instance across palettes
  const { steady } = await render({
    states: ["error", "question", "stopped", "working"],
    announce: null,
    from: [],
    config: { ...defaults, colors: palette.colors },
  });
  engine.parse(steady, 0);
  // oxlint-disable-next-line eslint/no-await-in-loop -- write palette WebP sequentially after stepping engine
  await still(`palette-${palette.name}`, draw(engine.step(5000)));
  console.log(`palette-${palette.name}.webp`);
}
