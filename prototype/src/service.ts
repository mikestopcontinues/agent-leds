// What the installed `agent-leds` service takes and renders, validated with
// Valibot at every `/api/*` boundary. Pure and DOM-free (zero throws).

import * as v from "valibot";
import { err, ok, type Result } from "./result";

export const STATES = ["error", "question", "stopped", "working"] as const;

const StateSchema = v.picklist(STATES);
export type State = v.InferOutput<typeof StateSchema>;

const HexColorSchema = v.pipe(v.string(), v.regex(/^#[0-9A-Fa-f]{6}$/));
const TripleSchema = v.tuple([v.number(), v.number(), v.number()]);
export type Triple = v.InferOutput<typeof TripleSchema>;

const PaletteSchema = v.object({
  error: HexColorSchema,
  question: HexColorSchema,
  stopped: HexColorSchema,
  working: HexColorSchema,
});
export type Palette = v.InferOutput<typeof PaletteSchema>;

const NamedPaletteSchema = v.object({
  name: v.string(),
  colors: PaletteSchema,
});
export type NamedPalette = v.InferOutput<typeof NamedPaletteSchema>;

const NamedPalettesSchema = v.array(NamedPaletteSchema);

/** How a change is announced; see `Snake` in the service's config. Levels are 0 to 1, timings milliseconds. */
const SnakeSchema = v.object({
  /** The brightness of the head's front, middle and back lights. A front or back at 0 is left out. */
  head: TripleSchema,
  /** Whether a dark light separates the head from the tail. */
  gap: v.boolean(),
  tail: v.number(),
  /** How long the old queue takes to fade out. */
  fade_out_ms: v.number(),
  /** The pace of everything after that: how long the head, and then the wave, takes to move on one light. */
  step_ms: v.number(),
});
export type Snake = v.InferOutput<typeof SnakeSchema>;

const ConfigSchema = v.object({
  brightness: v.number(),
  front_led: v.number(),
  balance: TripleSchema,
  /** How many minutes a stopped session keeps its light after it has been looked at, 0 to 1440. */
  keep_read_minutes: v.number(),
  /** How many days a session can stay silent before its light is dropped, whatever its state, 1 to 365. */
  abandon_days: v.number(),
  colors: PaletteSchema,
  snake: SnakeSchema,
});
export type Config = v.InferOutput<typeof ConfigSchema>;

/**
 * A queue to render, after a change from the queue `from` in which a session entered `announce`, if one did.
 * Without a config the service uses its saved one.
 */
const SceneSchema = v.object({
  states: v.array(StateSchema),
  announce: v.nullable(StateSchema),
  from: v.array(StateSchema),
  config: v.optional(ConfigSchema),
});
export type Scene = v.InferOutput<typeof SceneSchema>;

/** One program of an animation and how long it runs before the next is written. */
const StepSchema = v.object({
  program: v.string(),
  ms: v.number(),
});

/** What `agent-leds render` returns for a scene. */
const RenderingSchema = v.object({
  /** The state shown by each lit light, front of the queue first. */
  slots: v.array(StateSchema),
  /** The state colors as sent, scaled to look equally bright. */
  lit: PaletteSchema,
  /** The programs that announce the change, written one after another. */
  steps: v.array(StepSchema),
  /** The program that then holds the queue. */
  steady: v.string(),
  config: ConfigSchema,
});
export type Rendering = v.InferOutput<typeof RenderingSchema>;

const PositiveSecondsSchema = v.pipe(v.number(), v.finite(), v.gtValue(0));

const ShowRequestSchema = v.object({
  scene: SceneSchema,
  seconds: PositiveSecondsSchema,
});
export type ShowRequest = v.InferOutput<typeof ShowRequestSchema>;

const PlayRequestSchema = v.object({
  program: v.string(),
  seconds: PositiveSecondsSchema,
});
export type PlayRequest = v.InferOutput<typeof PlayRequestSchema>;

const ApiErrorSchema = v.object({
  error: v.string(),
});

function parseWithSchema<TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>>(
  schema: TSchema,
  value: unknown,
  label: string,
): Result<v.InferOutput<TSchema>, string> {
  const parsed = v.safeParse(schema, value);
  if (parsed.success) {
    return ok(parsed.output);
  }
  const detail = parsed.issues
    .map((issue) => {
      const path = v.getDotPath(issue);
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
  return err(`Invalid ${label}: ${detail}`);
}

export function isState(value: unknown): value is State {
  return v.is(StateSchema, value);
}

export function parseConfig(value: unknown): Result<Config, string> {
  return parseWithSchema(ConfigSchema, value, "config response from agent-leds");
}

export function parseRendering(value: unknown): Result<Rendering, string> {
  return parseWithSchema(RenderingSchema, value, "render response from agent-leds");
}

export function parseNamedPalettes(value: unknown): Result<NamedPalette[], string> {
  return parseWithSchema(NamedPalettesSchema, value, "palettes response from agent-leds");
}

export function parseScene(value: unknown): Result<Scene, string> {
  return parseWithSchema(SceneSchema, value, "scene payload");
}

export function parseShowRequest(value: unknown): Result<ShowRequest, string> {
  return parseWithSchema(ShowRequestSchema, value, "show request");
}

export function parsePlayRequest(value: unknown): Result<PlayRequest, string> {
  return parseWithSchema(PlayRequestSchema, value, "play request");
}

export function parseApiError(value: unknown): string | null {
  const parsed = v.safeParse(ApiErrorSchema, value);
  return parsed.success ? parsed.output.error : null;
}

/** The same hue with its light multiplied by `factor`. */
export function scaled(hex: string, factor: number): string {
  const channel = (at: number) =>
    Math.min(255, Math.max(0, Math.round(parseInt(hex.slice(at, at + 2), 16) * factor)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(1)}${channel(3)}${channel(5)}`.toUpperCase();
}

export type ConfigDiffEntry = {
  readonly label: string;
  readonly saved: string;
  readonly current: string;
};

const fmtTriple = (triple: Triple) => triple.map((n) => n.toFixed(2)).join(", ");

/** Computes a human-readable list of settings that differ from the service's saved config. */
export function diffConfigs(saved: Config, current: Config): ConfigDiffEntry[] {
  const diffs: ConfigDiffEntry[] = [];
  if (saved.brightness !== current.brightness) {
    diffs.push({
      label: "Overall brightness",
      saved: String(saved.brightness),
      current: String(current.brightness),
    });
  }
  if (saved.front_led !== current.front_led) {
    diffs.push({
      label: "Front LED",
      saved: `LED ${String(saved.front_led)}`,
      current: `LED ${String(current.front_led)}`,
    });
  }
  if (fmtTriple(saved.balance) !== fmtTriple(current.balance)) {
    diffs.push({
      label: "Die balance (R, G, B)",
      saved: fmtTriple(saved.balance),
      current: fmtTriple(current.balance),
    });
  }
  if (saved.keep_read_minutes !== current.keep_read_minutes) {
    diffs.push({
      label: "Keep after read",
      saved: `${String(saved.keep_read_minutes)} min`,
      current: `${String(current.keep_read_minutes)} min`,
    });
  }
  if (saved.abandon_days !== current.abandon_days) {
    diffs.push({
      label: "Silent abandon",
      saved: `${String(saved.abandon_days)} d`,
      current: `${String(current.abandon_days)} d`,
    });
  }
  for (const state of STATES) {
    if (saved.colors[state].toUpperCase() !== current.colors[state].toUpperCase()) {
      diffs.push({
        label: `Color · ${state}`,
        saved: saved.colors[state].toUpperCase(),
        current: current.colors[state].toUpperCase(),
      });
    }
  }
  if (fmtTriple(saved.snake.head) !== fmtTriple(current.snake.head)) {
    diffs.push({
      label: "Snake head",
      saved: fmtTriple(saved.snake.head),
      current: fmtTriple(current.snake.head),
    });
  }
  if (saved.snake.gap !== current.snake.gap) {
    diffs.push({
      label: "Head–tail gap",
      saved: saved.snake.gap ? "On" : "Off",
      current: current.snake.gap ? "On" : "Off",
    });
  }
  if (saved.snake.tail !== current.snake.tail) {
    diffs.push({
      label: "Snake tail",
      saved: saved.snake.tail.toFixed(2),
      current: current.snake.tail.toFixed(2),
    });
  }
  if (saved.snake.fade_out_ms !== current.snake.fade_out_ms) {
    diffs.push({
      label: "Fade out",
      saved: `${String(saved.snake.fade_out_ms)} ms`,
      current: `${String(current.snake.fade_out_ms)} ms`,
    });
  }
  if (saved.snake.step_ms !== current.snake.step_ms) {
    diffs.push({
      label: "Step pace",
      saved: `${String(saved.snake.step_ms)} ms`,
      current: `${String(current.snake.step_ms)} ms`,
    });
  }
  return diffs;
}
