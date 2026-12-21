// What the installed `agent-leds` service takes and renders, as the workshop sees it.

export const STATES = ["error", "question", "stopped", "working"] as const;
export type State = (typeof STATES)[number];
export type Palette = Record<State, string>;
export type NamedPalette = { name: string; colors: Palette };

/** How a change is announced; see `Snake` in the service's config. Levels are 0 to 1, timings milliseconds. */
export type Snake = {
  /** The brightness of the head's front, middle and back lights. A front or back at 0 is left out. */
  head: [number, number, number];
  /** Whether a dark light separates the head from the tail. */
  gap: boolean;
  tail: number;
  /** How long the old queue takes to fade out. */
  fade_out_ms: number;
  /** The pace of everything after that: how long the head, and then the wave, takes to move on one light. */
  step_ms: number;
};

export type Config = {
  brightness: number;
  front_led: number;
  balance: [number, number, number];
  /** How many minutes a stopped session keeps its light after it has been looked at, 0 to 1440. */
  keep_read_minutes: number;
  /** How many days a session can stay silent before its light is dropped, whatever its state, 1 to 365. */
  abandon_days: number;
  colors: Palette;
  snake: Snake;
};

/**
 * A queue to render, after a change from the queue `from` in which a session entered `announce`, if one did.
 * Without a config the service uses its saved one.
 */
export type Scene = { states: State[]; announce: State | null; from: State[]; config?: Config };

/** One program of an animation and how long it runs before the next is written. */
export type Step = { program: string; ms: number };

/** What `agent-leds render` returns for a scene. */
export type Rendering = {
  /** The state shown by each lit light, front of the queue first. */
  slots: State[];
  /** The state colors as sent, scaled to look equally bright. */
  lit: Palette;
  /** The programs that announce the change, written one after another. */
  steps: Step[];
  /** The program that then holds the queue. */
  steady: string;
  config: Config;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isState(value: unknown): value is State {
  return STATES.some((state) => state === value);
}

function isTriple(value: unknown): value is [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number" &&
    typeof value[2] === "number"
  );
}

function isPalette(value: unknown): value is Palette {
  return (
    isRecord(value) &&
    typeof value.error === "string" &&
    typeof value.question === "string" &&
    typeof value.stopped === "string" &&
    typeof value.working === "string"
  );
}

function isSnake(value: unknown): value is Snake {
  return (
    isRecord(value) &&
    isTriple(value.head) &&
    typeof value.gap === "boolean" &&
    typeof value.tail === "number" &&
    typeof value.fade_out_ms === "number" &&
    typeof value.step_ms === "number"
  );
}

export function isConfig(value: unknown): value is Config {
  return (
    isRecord(value) &&
    typeof value.brightness === "number" &&
    typeof value.front_led === "number" &&
    isTriple(value.balance) &&
    typeof value.keep_read_minutes === "number" &&
    typeof value.abandon_days === "number" &&
    isPalette(value.colors) &&
    isSnake(value.snake)
  );
}

function isStep(value: unknown): value is Step {
  return isRecord(value) && typeof value.program === "string" && typeof value.ms === "number";
}

export function parseConfig(value: unknown): Config {
  if (!isConfig(value)) throw new Error("Invalid config response from agent-leds");
  return value;
}

export function parseRendering(value: unknown): Rendering {
  if (
    !isRecord(value) ||
    !Array.isArray(value.slots) ||
    !value.slots.every(isState) ||
    !isPalette(value.lit) ||
    !Array.isArray(value.steps) ||
    !value.steps.every(isStep) ||
    typeof value.steady !== "string" ||
    !isConfig(value.config)
  ) {
    throw new Error("Invalid render response from agent-leds");
  }
  return {
    slots: value.slots,
    lit: value.lit,
    steps: value.steps,
    steady: value.steady,
    config: value.config,
  };
}

export function parseNamedPalettes(value: unknown): NamedPalette[] {
  if (!Array.isArray(value)) throw new Error("Invalid palettes response from agent-leds");
  return value.map((entry) => {
    if (!isRecord(entry) || typeof entry.name !== "string" || !isPalette(entry.colors)) {
      throw new Error("Invalid palette entry from agent-leds");
    }
    return { name: entry.name, colors: entry.colors };
  });
}

/** The same hue with its light multiplied by `factor`. */
export function scaled(hex: string, factor: number): string {
  const channel = (at: number) =>
    Math.min(255, Math.round(parseInt(hex.slice(at, at + 2), 16) * factor))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(1)}${channel(3)}${channel(5)}`.toUpperCase();
}
