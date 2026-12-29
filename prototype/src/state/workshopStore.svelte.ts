import { AnimationFrames, Debounced, IsDocumentVisible, PersistedState } from "runed";
import { toast } from "svelte-sonner";
import { type Gamut, type Model, type RGB } from "../color";
import { Engine, LED_COUNT } from "../engine";
import {
  STATES,
  diffConfigs,
  parseConfig,
  parseNamedPalettes,
  parseRendering,
  scaled,
  type Config,
  type ConfigDiffEntry,
  type NamedPalette,
  type Palette,
  type Rendering,
  type Scene,
  type Snake,
  type State,
} from "../service";
import {
  DEFAULT_PREVIEW_LOOK,
  DEVICE_HOLD_SECONDS,
  PRESETS,
  detectGamut,
  errorText,
  fetchApi,
  postVoidApi,
  previewLookSerializer,
  sameJson,
  withTripleAt,
  type PreviewLook,
} from "./workshopApi";

export type QueueItem = {
  readonly id: number;
  readonly state: State;
};

export type PlaybackKind = "steady" | "transition" | "dies" | "sandbox";

function createDarkFrame(): RGB[] {
  return Array.from({ length: LED_COUNT }, (): RGB => [0, 0, 0]);
}

export class WorkshopStore {
  readonly gamut: Gamut = detectGamut();

  engine = $state.raw<Engine | null>(null);
  saved = $state.raw<Config | null>(null);
  config = $state.raw<Config | null>(null);
  palettes = $state.raw<NamedPalette[]>([]);
  rendering = $state.raw<Rendering | null>(null);
  frame = $state.raw<RGB[]>(createDarkFrame());

  loadError = $state<string | null>(null);
  statusMessage = $state<{ readonly text: string; readonly bad: boolean } | null>(null);
  busyAction = $state<"save" | "device" | "dies" | null>(null);
  deviceHoldRemaining = $state(0);
  playbackKind = $state<PlaybackKind>("steady");
  playbackProgress = $state(0);
  sandboxProgram = $state("#FF0000 #FF7000 #0710EE #29EA18 ease");
  sandboxError = $state<string | null>(null);

  #nextId = 1;
  items = $state.raw<QueueItem[]>([]);
  #replayCounter = $state(0);
  #sceneVersion = $state(0);
  #playChange = false;
  #lastEntered: State | null = null;
  #before: State[] | null = null;

  #lastFrameSignature = "";
  #transitionStartMs = 0;
  #transitionDurationMs = 0;
  #stepTimers: number[] = [];
  #holdInterval: number | null = null;

  readonly #previewLook = new PersistedState<PreviewLook>(
    "agent-leds:preview-look:v1",
    DEFAULT_PREVIEW_LOOK,
    { serializer: previewLookSerializer },
  );
  readonly #documentVisible = new IsDocumentVisible();
  readonly #debouncedSceneVersion: Debounced<number>;
  readonly #frames: AnimationFrames;

  readonly ready = $derived(this.engine !== null && this.config !== null && this.saved !== null);
  readonly documentVisible = $derived(this.#documentVisible.current);
  readonly trueColor = $derived(this.#previewLook.current.trueColor);
  readonly diffusion = $derived(this.#previewLook.current.diffusion);
  readonly model = $derived<Model>({
    exposure: this.#previewLook.current.exposure,
    response: this.#previewLook.current.response,
  });
  readonly isPreviewLookCustom = $derived(
    !sameJson(this.#previewLook.current, DEFAULT_PREVIEW_LOOK),
  );

  readonly orderedItems = $derived.by(() =>
    this.items.toSorted((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || a.id - b.id),
  );

  readonly queuedStates = $derived.by(() => this.items.map((entry) => entry.state));
  readonly overflowCount = $derived(Math.max(0, this.items.length - LED_COUNT));

  readonly unsavedDiffs = $derived.by<ConfigDiffEntry[]>(() => {
    if (!this.saved || !this.config) return [];
    return diffConfigs(this.saved, this.config);
  });

  readonly isUnsaved = $derived(this.unsavedDiffs.length > 0);
  readonly changeMs = $derived(this.rendering?.steps.reduce((sum, step) => sum + step.ms, 0) ?? 0);

  readonly activePaletteName = $derived.by(() => {
    if (!this.config) return null;
    const currentColors = this.config.colors;
    const match = this.palettes.find((palette) => sameJson(palette.colors, currentColors));
    return match?.name ?? null;
  });

  readonly ledSlotStates = $derived.by<Array<State | null>>(() => {
    const slots = this.rendering?.slots ?? [];
    const frontLed = this.config?.front_led ?? 7;
    return Array.from({ length: LED_COUNT }, (_, led) => {
      const queueIndex = frontLed === 0 ? led : LED_COUNT - 1 - led;
      return slots[queueIndex] ?? null;
    });
  });

  readonly diesProgram = $derived.by(() => {
    const balance = this.config?.balance ?? [0.32, 0.54, 0.14];
    const dimmest = Math.min(...balance);
    const dies = ["#FF0000", "#00FF00", "#0000FF"].map((die, index) =>
      scaled(die, dimmest / (balance[index] ?? 1)),
    );
    return `${dies[0] ?? "#000000"} ${dies[0] ?? "#000000"} #000000 ${dies[1] ?? "#000000"} ${dies[1] ?? "#000000"} #000000 ${dies[2] ?? "#000000"} ${dies[2] ?? "#000000"}`;
  });

  constructor() {
    this.items = (PRESETS[1]?.states ?? []).map((state) => this.#makeItem(state));
    this.#debouncedSceneVersion = new Debounced(() => this.#sceneVersion, 35);

    this.#frames = new AnimationFrames(
      ({ timestamp }) => {
        const currentEngine = this.engine;
        if (!currentEngine) return;
        const next = currentEngine.step(timestamp);
        const signature = next.join();
        if (signature !== this.#lastFrameSignature) {
          this.#lastFrameSignature = signature;
          this.frame = next;
        }
        if (this.playbackKind === "transition" && this.#transitionDurationMs > 0) {
          const elapsed = Math.max(0, timestamp - this.#transitionStartMs);
          this.playbackProgress = Math.min(1, elapsed / this.#transitionDurationMs);
        }
      },
      { immediate: false },
    );

    $effect(() => {
      const shouldRun = this.#documentVisible.current && this.engine !== null;
      if (shouldRun && !this.#frames.running) {
        this.#frames.start();
      } else if (!shouldRun && this.#frames.running) {
        this.#frames.stop();
      }
    });

    $effect(() => {
      const version = this.#debouncedSceneVersion.current;
      const replayTick = this.#replayCounter;
      const currentConfig = this.config;
      const currentEngine = this.engine;
      if (!currentConfig || !currentEngine || version < 0 || replayTick < 0) {
        return undefined;
      }

      const controller = new AbortController();
      const states = this.items.map((entry) => entry.state);
      const scene: Scene = { ...this.#changeFor(states), config: currentConfig };
      const shouldPlay = this.#playChange;
      this.#playChange = false;

      void this.#renderScene(scene, shouldPlay, controller.signal);

      return () => {
        controller.abort();
        this.#clearStepTimers();
      };
    });

    void this.reload();
  }

  #makeItem(state: State): QueueItem {
    return { id: this.#nextId++, state };
  }

  #changeFor(states: State[]): Omit<Scene, "config"> {
    return this.#before
      ? { states, announce: this.#lastEntered, from: this.#before }
      : { states, announce: states.at(-1) ?? null, from: [] };
  }

  #clearStepTimers(): void {
    for (const timer of this.#stepTimers) {
      window.clearTimeout(timer);
    }
    this.#stepTimers = [];
  }

  #clearHoldInterval(): void {
    if (this.#holdInterval !== null) {
      window.clearInterval(this.#holdInterval);
      this.#holdInterval = null;
    }
  }

  destroy(): void {
    this.#clearStepTimers();
    this.#clearHoldInterval();
    this.#frames.stop();
  }

  async reload(): Promise<void> {
    this.loadError = null;
    try {
      const [wasmResponse, initialRendering, loadedPalettes] = await Promise.all([
        fetch("/sdled.wasm"),
        fetchApi("/api/render", parseRendering, { states: [], announce: null, from: [] }),
        fetchApi("/api/palettes", parseNamedPalettes),
      ]);
      if (!wasmResponse.ok) {
        throw new Error(`Failed to load sdled.wasm (${String(wasmResponse.status)})`);
      }
      const loadedEngine = await Engine.load(await wasmResponse.arrayBuffer());
      this.engine = loadedEngine;
      this.saved = initialRendering.config;
      this.config = initialRendering.config;
      this.palettes = loadedPalettes;
      this.#sceneVersion += 1;
      this.#debouncedSceneVersion.setImmediately(this.#sceneVersion);
    } catch (error) {
      this.loadError = errorText(error);
    }
  }

  #runProgram(program: string): boolean {
    const currentEngine = this.engine;
    if (!currentEngine) return false;
    const parsed = currentEngine.parse(program, performance.now());
    if (!parsed.ok) {
      const detail = `Firmware rejected program: ${parsed.error} (line ${String(parsed.line)}, col ${String(parsed.column)})`;
      this.statusMessage = { text: detail, bad: true };
      toast.error(detail);
      return false;
    }
    return true;
  }

  async #renderScene(scene: Scene, shouldPlay: boolean, signal: AbortSignal): Promise<void> {
    try {
      const result = await fetchApi("/api/render", parseRendering, scene, signal);
      if (signal.aborted) return;
      this.rendering = result;
      this.statusMessage = null;
      this.#clearStepTimers();

      const steps = shouldPlay ? result.steps : [];
      const totalDuration = steps.reduce((sum, step) => sum + step.ms, 0);
      if (steps.length > 0 && totalDuration > 0) {
        this.playbackKind = "transition";
        this.playbackProgress = 0;
        this.#transitionStartMs = performance.now();
        this.#transitionDurationMs = totalDuration;
      } else {
        this.playbackKind = "steady";
        this.playbackProgress = 1;
        this.#transitionDurationMs = 0;
      }

      let offsetMs = 0;
      for (const step of steps) {
        const timer = window.setTimeout(() => {
          this.#runProgram(step.program);
        }, offsetMs);
        this.#stepTimers.push(timer);
        offsetMs += step.ms;
      }
      const finalTimer = window.setTimeout(() => {
        this.#runProgram(result.steady);
        this.playbackKind = "steady";
        this.playbackProgress = 1;
      }, offsetMs);
      this.#stepTimers.push(finalTimer);
    } catch (error) {
      if (signal.aborted) return;
      const text = errorText(error);
      this.statusMessage = { text, bad: true };
      toast.error(text);
    }
  }

  #bumpScene(immediate = false): void {
    this.#sceneVersion += 1;
    if (immediate) {
      this.#debouncedSceneVersion.setImmediately(this.#sceneVersion);
    }
  }

  #startDeviceHoldCountdown(): void {
    this.#clearHoldInterval();
    this.deviceHoldRemaining = DEVICE_HOLD_SECONDS;
    this.#holdInterval = window.setInterval(() => {
      if (this.deviceHoldRemaining <= 1) {
        this.deviceHoldRemaining = 0;
        this.#clearHoldInterval();
      } else {
        this.deviceHoldRemaining -= 1;
      }
    }, 1000);
  }

  addItem(state: State): void {
    this.#before = this.queuedStates;
    this.#lastEntered = state;
    this.#playChange = true;
    this.items = [...this.items, this.#makeItem(state)];
    this.#bumpScene(true);
  }

  updateItemState(id: number, state: State): void {
    this.#before = this.queuedStates;
    this.#lastEntered = state;
    this.#playChange = true;
    this.items = this.items.map((entry) => (entry.id === id ? { ...entry, state } : entry));
    this.#bumpScene(true);
  }

  removeItem(id: number): void {
    this.#before = this.queuedStates;
    this.#lastEntered = null;
    this.#playChange = true;
    this.items = this.items.filter((entry) => entry.id !== id);
    this.#bumpScene(true);
  }

  dismissNonWorking(): void {
    const remaining = this.items.filter((entry) => entry.state === "working");
    if (remaining.length === this.items.length) return;
    this.#before = this.queuedStates;
    this.#lastEntered = null;
    this.#playChange = true;
    this.items = remaining;
    this.#bumpScene(true);
  }

  applyPreset(states: readonly State[]): void {
    this.#before = this.queuedStates;
    this.#lastEntered = null;
    this.#playChange = true;
    this.items = states.map((state) => this.#makeItem(state));
    this.#bumpScene(true);
  }

  replay(): void {
    this.#playChange = true;
    this.#replayCounter += 1;
  }

  updateConfig(patch: Partial<Config>, immediate = false): void {
    if (!this.config) return;
    this.config = { ...this.config, ...patch };
    this.#bumpScene(immediate);
  }

  setColor(state: State, color: string): void {
    if (!this.config) return;
    this.config = {
      ...this.config,
      colors: { ...this.config.colors, [state]: color.toUpperCase() },
    };
    this.#bumpScene(false);
  }

  applyPalette(colors: Palette): void {
    if (!this.config) return;
    this.config = { ...this.config, colors: { ...colors } };
    this.#bumpScene(true);
  }

  setBalance(die: number, value: number): void {
    if (!this.config) return;
    this.config = {
      ...this.config,
      balance: withTripleAt(this.config.balance, die, value),
    };
    this.#bumpScene(false);
  }

  setSnake(patch: Partial<Snake>, immediate = false): void {
    if (!this.config) return;
    this.#playChange = true;
    this.config = {
      ...this.config,
      snake: { ...this.config.snake, ...patch },
    };
    this.#bumpScene(immediate);
  }

  setHead(light: number, level: number): void {
    if (!this.config) return;
    this.setSnake({ head: withTripleAt(this.config.snake.head, light, level) });
  }

  revert(): void {
    if (!this.saved || !this.isUnsaved) return;
    this.config = this.saved;
    this.#bumpScene(true);
    const text = "Reverted to the service’s saved settings.";
    this.statusMessage = { text, bad: false };
    toast.info(text);
  }

  async save(): Promise<void> {
    if (!this.config || !this.isUnsaved || this.busyAction !== null) return;
    this.busyAction = "save";
    try {
      const savedConfig = await fetchApi("/api/config", parseConfig, this.config);
      this.saved = savedConfig;
      this.config = savedConfig;
      this.#bumpScene(true);
      const text = "Saved. The service is using these settings now.";
      this.statusMessage = { text, bad: false };
      toast.success(text);
    } catch (error) {
      const text = errorText(error);
      this.statusMessage = { text, bad: true };
      toast.error(text);
    } finally {
      this.busyAction = null;
    }
  }

  async showOnDevice(): Promise<void> {
    if (!this.config || this.busyAction !== null) return;
    this.busyAction = "device";
    try {
      await postVoidApi("/api/show", {
        scene: { ...this.#changeFor(this.queuedStates), config: this.config },
        seconds: DEVICE_HOLD_SECONDS,
      });
      this.#startDeviceHoldCountdown();
      const text = `Showing on SidePulse Pro for ${String(DEVICE_HOLD_SECONDS)} s, then the real queue returns.`;
      this.statusMessage = { text, bad: false };
      toast.success(text);
    } catch (error) {
      const text = errorText(error);
      this.statusMessage = { text, bad: true };
      toast.error(text);
    } finally {
      this.busyAction = null;
    }
  }

  showDiesHere(): void {
    this.#clearStepTimers();
    if (this.#runProgram(this.diesProgram)) {
      this.playbackKind = "dies";
      this.playbackProgress = 1;
      const text = "Showing equal-brightness RGB die pairs on the preview strip.";
      this.statusMessage = { text, bad: false };
      toast.info(text);
    }
  }

  async showDiesOnDevice(): Promise<void> {
    if (this.busyAction !== null) return;
    this.busyAction = "dies";
    try {
      await postVoidApi("/api/play", {
        program: this.diesProgram,
        seconds: DEVICE_HOLD_SECONDS,
      });
      this.#startDeviceHoldCountdown();
      const text = `Showing RGB dies on SidePulse Pro for ${String(DEVICE_HOLD_SECONDS)} s.`;
      this.statusMessage = { text, bad: false };
      toast.success(text);
    } catch (error) {
      const text = errorText(error);
      this.statusMessage = { text, bad: true };
      toast.error(text);
    } finally {
      this.busyAction = null;
    }
  }

  runSandboxProgram(program: string): boolean {
    this.sandboxProgram = program;
    const currentEngine = this.engine;
    if (!currentEngine) return false;
    this.#clearStepTimers();
    const parsed = currentEngine.parse(program, performance.now());
    if (!parsed.ok) {
      this.sandboxError = `${parsed.error} at line ${String(parsed.line)}, col ${String(parsed.column)}`;
      return false;
    }
    this.sandboxError = null;
    this.playbackKind = "sandbox";
    this.playbackProgress = 1;
    toast.info("Running custom LEDS.LED program in firmware interpreter.");
    return true;
  }

  async playSandboxOnDevice(program: string): Promise<void> {
    if (!this.runSandboxProgram(program) || this.busyAction !== null) return;
    this.busyAction = "device";
    try {
      await postVoidApi("/api/play", { program, seconds: DEVICE_HOLD_SECONDS });
      this.#startDeviceHoldCountdown();
      toast.success(
        `Playing custom program on SidePulse Pro for ${String(DEVICE_HOLD_SECONDS)} s.`,
      );
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      this.busyAction = null;
    }
  }

  setTrueColor(enabled: boolean): void {
    this.#previewLook.current = { ...this.#previewLook.current, trueColor: enabled };
  }

  toggleTrueColor(): void {
    this.setTrueColor(!this.trueColor);
  }

  setExposure(exposure: number): void {
    this.#previewLook.current = { ...this.#previewLook.current, exposure };
  }

  setResponse(response: number): void {
    this.#previewLook.current = { ...this.#previewLook.current, response };
  }

  setDiffusion(diffusion: number): void {
    this.#previewLook.current = { ...this.#previewLook.current, diffusion };
  }

  resetPreviewLook(): void {
    this.#previewLook.current = { ...DEFAULT_PREVIEW_LOOK };
    toast.info("Reset display model to eye-matched WS2816 defaults.");
  }
}
