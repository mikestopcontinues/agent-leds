import * as v from "valibot";
import { DEFAULT_MODEL, type Gamut } from "../color";
import { type Result } from "../result";
import { parseApiError, type State, type Triple } from "../service";

export type PresetKey = "Empty" | "One of each" | "Busy day" | "Overflow (14)";

export const MAX_PROGRAM_BYTES = 512;
export const MAX_PROGRAM_LINES = 20;
export const DEVICE_HOLD_SECONDS = 10;
const DEFAULT_DIFFUSION = 0.2;

export const PRESETS: ReadonlyArray<{
  readonly name: PresetKey;
  readonly states: readonly State[];
}> = [
  { name: "Empty", states: [] },
  { name: "One of each", states: ["error", "question", "stopped", "working"] },
  {
    name: "Busy day",
    states: [
      "error",
      "question",
      "question",
      "stopped",
      "stopped",
      "working",
      "working",
      "working",
    ],
  },
  {
    name: "Overflow (14)",
    states: [
      "error",
      "error",
      "question",
      "question",
      "question",
      "stopped",
      "stopped",
      "stopped",
      "stopped",
      "working",
      "working",
      "working",
      "working",
      "working",
    ],
  },
];

const PreviewLookSchema = v.object({
  trueColor: v.boolean(),
  exposure: v.pipe(v.number(), v.minValue(0.25), v.maxValue(4)),
  response: v.pipe(v.number(), v.minValue(0.2), v.maxValue(2.4)),
  diffusion: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
});

export type PreviewLook = v.InferOutput<typeof PreviewLookSchema>;

export const DEFAULT_PREVIEW_LOOK: PreviewLook = {
  trueColor: true,
  exposure: DEFAULT_MODEL.exposure,
  response: DEFAULT_MODEL.response,
  diffusion: DEFAULT_DIFFUSION,
};

export const previewLookSerializer = {
  serialize: (value: PreviewLook): string => JSON.stringify(value),
  deserialize: (raw: string): PreviewLook => {
    try {
      const parsed = v.safeParse(PreviewLookSchema, JSON.parse(raw) as unknown);
      return parsed.success ? parsed.output : DEFAULT_PREVIEW_LOOK;
    } catch {
      return DEFAULT_PREVIEW_LOOK;
    }
  },
};

export function detectGamut(): Gamut {
  if (typeof window === "undefined" || typeof CSS === "undefined") return "srgb";
  return window.matchMedia("(color-gamut: p3)").matches &&
    CSS.supports("color", "color(display-p3 1 0 0)")
    ? "p3"
    : "srgb";
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function withTripleAt(tuple: Triple, index: number, value: number): Triple {
  return [
    index === 0 ? value : tuple[0],
    index === 1 ? value : tuple[1],
    index === 2 ? value : tuple[2],
  ];
}

export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export async function fetchApi<T>(
  path: string,
  parse: (value: unknown) => Result<T, string>,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(
    path,
    body === undefined
      ? { signal }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        },
  );
  const data: unknown = await response.json();
  if (!response.ok) {
    const apiError = parseApiError(data);
    throw new Error(apiError ?? `Request failed (${String(response.status)})`);
  }
  const parsed = parse(data);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return parsed.value;
}

export async function postVoidApi(path: string, body: unknown): Promise<void> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data: unknown = await response.json();
  if (!response.ok) {
    const apiError = parseApiError(data);
    throw new Error(apiError ?? `Request failed (${String(response.status)})`);
  }
}
