import type { JSX } from "@solidjs/web";
import { For, Show, createEffect, createSignal } from "solid-js";
import styles from "./App.module.css";
import {
  DEFAULT_MODEL,
  appearanceHex,
  css,
  deviceColorFor,
  fromHex,
  toHex,
  type Gamut,
  type Model,
  type RGB,
} from "./color";
import { Engine, LED_COUNT } from "./engine";
import {
  STATES,
  isRecord,
  isState,
  parseConfig,
  parseNamedPalettes,
  parseRendering,
  scaled,
  type Config,
  type NamedPalette,
  type Rendering,
  type Scene,
  type Snake,
  type State,
} from "./service";

type Item = { id: number; state: State };

const MAX_BYTES = 512;
const DEVICE_HOLD_SECONDS = 10;
// Matched against the device by eye, like the default color model.
const DEFAULT_DIFFUSION = 0.2;

const GAMUT: Gamut =
  window.matchMedia("(color-gamut: p3)").matches && CSS.supports("color", "color(display-p3 1 0 0)")
    ? "p3"
    : "srgb";

async function api<T>(path: string, parse: (value: unknown) => T, body?: unknown): Promise<T> {
  const response = await fetch(
    path,
    body === undefined
      ? undefined
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const data: unknown = await response.json();
  if (!response.ok) {
    const error = isRecord(data) && typeof data.error === "string" ? data.error : undefined;
    throw new Error(error ?? `Request failed (${String(response.status)})`);
  }
  return parse(data);
}

const ignoreResponse = (): null => null;
const withTripleAt = (
  tuple: [number, number, number],
  index: number,
  value: number,
): [number, number, number] => [
  index === 0 ? value : tuple[0],
  index === 1 ? value : tuple[1],
  index === 2 ? value : tuple[2],
];

const bytes = (text: string) => new TextEncoder().encode(text).length;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const PRESETS: Record<string, State[]> = {
  Empty: [],
  "One of each": ["error", "question", "stopped", "working"],
  "Busy day": [
    "error",
    "question",
    "question",
    "stopped",
    "stopped",
    "working",
    "working",
    "working",
  ],
  "Overflow (14)": [
    "error",
    "error",
    "question",
    "question",
    "question",
    "stopped",
    "stopped",
    "stopped",
    "stopped",
    ...Array<State>(5).fill("working"),
  ],
};

let nextId = 1;
const item = (state: State): Item => ({ id: nextId++, state });
const inQueueOrder = (items: Item[]) =>
  items.toSorted((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || a.id - b.id);

export function App(): JSX.Element {
  const [engine, setEngine] = createSignal<Engine | null>(null);
  const [initialConfig, setInitialConfig] = createSignal<Config | null>(null);
  const [palettes, setPalettes] = createSignal<NamedPalette[]>([]);
  const [loadError, setLoadError] = createSignal<string | null>(null);

  const loadEngine = async () => {
    try {
      const response = await fetch("/sdled.wasm");
      const loaded = await Engine.load(await response.arrayBuffer());
      setEngine(loaded);
    } catch (error) {
      setLoadError(errorText(error));
    }
  };
  const loadInitial = async () => {
    try {
      const service = await api("/api/render", parseRendering, {
        states: [],
        announce: null,
        from: [],
      });
      setInitialConfig(service.config);
    } catch (error) {
      setLoadError(errorText(error));
    }
  };
  const loadPalettes = async () => {
    try {
      setPalettes(await api("/api/palettes", parseNamedPalettes));
    } catch (error) {
      setLoadError(errorText(error));
    }
  };

  createEffect(
    () => true,
    () => {
      void loadEngine();
      void loadInitial();
      void loadPalettes();
    },
  );

  const ready = () => {
    const loadedEngine = engine();
    const loadedConfig = initialConfig();
    if (!loadedEngine || !loadedConfig) return null;
    return { engine: loadedEngine, config: loadedConfig };
  };

  return (
    <Show when={ready()} keyed fallback={<p class={styles.loading}>{loadError() ?? "Loading…"}</p>}>
      {(loaded) => (
        <Workshop engine={loaded.engine} initialConfig={loaded.config} palettes={palettes()} />
      )}
    </Show>
  );
}

function Workshop(props: {
  engine: Engine;
  initialConfig: Config;
  palettes: NamedPalette[];
}): JSX.Element {
  // The settings the service has, and the ones being tried here.
  const [saved, setSaved] = createSignal<Config>(props.initialConfig);
  const [config, setConfig] = createSignal<Config>(props.initialConfig);
  const [items, setItems] = createSignal<Item[]>(() => (PRESETS["One of each"] ?? []).map(item));
  const [rendering, setRendering] = createSignal<Rendering | null>(null);
  const [replays, setReplays] = createSignal(0);
  const [trueColor, setTrueColor] = createSignal(true);
  const [model, setModel] = createSignal<Model>(DEFAULT_MODEL);
  const [diffusion, setDiffusion] = createSignal(DEFAULT_DIFFUSION);
  const [message, setMessage] = createSignal<{ text: string; bad: boolean } | null>(null);
  // Whether the next render plays the change; set by whatever should show it, consumed once.
  let playChange = false;
  let lastEntered: State | null = null;
  // The queue before the last change made on this page.
  let before: State[] | null = null;

  function fail(error: unknown) {
    setMessage({ text: errorText(error), bad: true });
  }

  function run(program: string) {
    const parsed = props.engine.parse(program, performance.now());
    if (!parsed.ok) {
      setMessage({
        text: `The firmware rejects this: ${parsed.error} at line ${String(parsed.line)}`,
        bad: true,
      });
    }
    return parsed.ok;
  }

  /** The change to show for a queue: the last one made on this page, or until then the newest item arriving from dark. */
  function changeTo(states: State[]): Omit<Scene, "config"> {
    return before
      ? { states, announce: lastEntered, from: before }
      : { states, announce: states.at(-1) ?? null, from: [] };
  }

  // Render through the service and play the result whenever the queue or a setting changes.
  createEffect(
    () => ({
      config: config(),
      items: items(),
      replays: replays(),
    }),
    ({ config: currentConfig, items: currentItems }) => {
      let stale = false;
      const timers: number[] = [];
      const states = currentItems.map((entry) => entry.state);
      // Always render the change, so its programs and timing are on hand; play it only when asked.
      const scene: Scene = { ...changeTo(states), config: currentConfig };
      const play = playChange;
      playChange = false;

      const renderScene = async () => {
        try {
          const result = await api("/api/render", parseRendering, scene);
          if (stale) return;
          setRendering(result);
          setMessage(null);
          // Write each program when the one before it ends, as the service does.
          let at = 0;
          for (const step of play ? result.steps : []) {
            timers.push(window.setTimeout(() => run(step.program), at));
            at += step.ms;
          }
          timers.push(window.setTimeout(() => run(result.steady), at));
        } catch (error) {
          if (!stale) fail(error);
        }
      };
      void renderScene();

      return () => {
        stale = true;
        for (const timer of timers) window.clearTimeout(timer);
      };
    },
  );

  const queued = () => items().map((entry) => entry.state);
  const change = () => changeTo(queued());
  const unsaved = () => !same(config(), saved());

  function changeQueue(next: Item[], entered: State | null) {
    before = queued();
    lastEntered = entered;
    playChange = true;
    setItems(next);
  }

  function replay() {
    playChange = true;
    setReplays((value) => value + 1);
  }

  const updateConfig = (patch: Partial<Config>) =>
    setConfig((current) => ({ ...current, ...patch }));
  const setColor = (state: State, color: string) =>
    setConfig((current) => ({ ...current, colors: { ...current.colors, [state]: color } }));
  const setBalance = (die: number, value: number) =>
    setConfig((current) => ({
      ...current,
      balance: withTripleAt(current.balance, die, value),
    }));

  // A change to the snake replays it, so each adjustment is seen at once.
  function setSnake(patch: Partial<Snake>) {
    playChange = true;
    setConfig((current) => ({ ...current, snake: { ...current.snake, ...patch } }));
  }

  const setHead = (light: number, level: number) =>
    setSnake({
      head: withTripleAt(config().snake.head, light, level),
    });

  async function act(action: () => Promise<string>) {
    try {
      setMessage({ text: await action(), bad: false });
    } catch (error) {
      fail(error);
    }
  }

  const showOnDevice = () =>
    act(async () => {
      await api("/api/show", ignoreResponse, {
        scene: { ...change(), config: config() },
        seconds: DEVICE_HOLD_SECONDS,
      });
      return `Showing these settings on the device for ${String(DEVICE_HOLD_SECONDS)} seconds, then the real queue returns.`;
    });

  const save = () =>
    act(async () => {
      const result = await api("/api/config", parseConfig, config());
      setSaved(result);
      setConfig(result);
      return "Saved. The service is using these settings now.";
    });

  // The three dies side by side, each scaled so that all look as bright as the dimmest one at full value.
  const diesProgram = () => {
    const balance = config().balance;
    const dimmest = Math.min(...balance);
    const dies = ["#FF0000", "#00FF00", "#0000FF"].map((die, index) =>
      scaled(die, dimmest / (balance[index] ?? 1)),
    );
    return `${dies[0] ?? "#000000"} ${dies[0] ?? "#000000"} #000000 ${dies[1] ?? "#000000"} ${dies[1] ?? "#000000"} #000000 ${dies[2] ?? "#000000"} ${dies[2] ?? "#000000"}`;
  };

  const showDiesOnDevice = () =>
    act(async () => {
      await api("/api/play", ignoreResponse, {
        program: diesProgram(),
        seconds: DEVICE_HOLD_SECONDS,
      });
      return `Showing the dies on the device for ${String(DEVICE_HOLD_SECONDS)} seconds, then the real queue returns.`;
    });

  const changeMs = () => rendering()?.steps.reduce((sum, step) => sum + step.ms, 0) ?? 0;

  return (
    <main class={styles.app}>
      <header>
        <h1>agent-leds workshop</h1>
        <p>
          Tune the service's settings against the device. The lights below are what the service
          renders, run in the firmware's own interpreter.{" "}
          {GAMUT === "p3" ? "This display shows Display P3." : "This display is limited to sRGB."}
        </p>
      </header>

      <section class={styles.stage}>
        <Strip
          engine={props.engine}
          trueColor={trueColor()}
          model={model()}
          diffusion={diffusion()}
          frontLed={config().front_led}
        />
        <div class={styles.actions}>
          <button type="button" onClick={replay}>
            Replay the change
          </button>
          <button type="button" onClick={() => void showOnDevice()}>
            Show on device
          </button>
          <span class={unsaved() ? `${styles.status} ${styles.unsaved}` : styles.status}>
            {unsaved() ? "Unsaved changes" : "Saved to the service"}
          </span>
          <button type="button" disabled={!unsaved()} onClick={() => setConfig(saved())}>
            Revert
          </button>
          <button
            type="button"
            class={styles.primary}
            disabled={!unsaved()}
            onClick={() => void save()}
          >
            Save to the service
          </button>
        </div>
        <Show when={message()} keyed>
          {(current) => (
            <p class={current.bad ? `${styles.message} ${styles.bad}` : styles.message}>
              {current.text}
            </p>
          )}
        </Show>
      </section>

      <div class={styles.panels}>
        <section>
          <h2>Queue</h2>
          <div class={styles.row}>
            <For each={STATES}>
              {(state) => (
                <button type="button" onClick={() => changeQueue([...items(), item(state)], state)}>
                  <Swatch color={config().colors[state]} trueColor={trueColor()} model={model()} />{" "}
                  + {state}
                </button>
              )}
            </For>
          </div>
          <ol class={styles.queue}>
            <For
              each={inQueueOrder(items())}
              keyed={(entry) => entry.id}
              fallback={<li class={styles.empty}>Nothing in the queue: the lights are off.</li>}
            >
              {(entry) => (
                <li>
                  <Swatch
                    color={config().colors[entry().state]}
                    trueColor={trueColor()}
                    model={model()}
                  />
                  <select
                    value={entry().state}
                    onChange={(event) => {
                      const state = event.currentTarget.value;
                      if (!isState(state)) return;
                      changeQueue(
                        items().map((other) =>
                          other.id === entry().id ? { ...other, state } : other,
                        ),
                        state,
                      );
                    }}
                  >
                    <For each={STATES}>{(state) => <option>{state}</option>}</For>
                  </select>
                  <button
                    type="button"
                    aria-label="Remove"
                    onClick={() =>
                      changeQueue(
                        items().filter((other) => other.id !== entry().id),
                        null,
                      )
                    }
                  >
                    ×
                  </button>
                </li>
              )}
            </For>
          </ol>
          <div class={styles.row}>
            <For each={Object.entries(PRESETS)}>
              {([name, states]) => (
                <button type="button" onClick={() => changeQueue(states.map(item), null)}>
                  {name}
                </button>
              )}
            </For>
          </div>
          <p class={styles.note}>
            A test queue for this page only. Adding an item or changing its state plays the change.
          </p>
        </section>

        <section>
          <h2>Change animation</h2>
          <p class={styles.note}>
            The lights fade out. A head in the new state's color crosses the strip toward the front
            of the queue and pulls the new queue in as its tail. The queue then rises to full in a
            wave from its front to its back: each light, the front one included, goes dark just
            before the wave reaches it, then rises at an even pace.
          </p>
          <h3>Head</h3>
          <For each={["Front", "Middle", "Back"]}>
            {(light, index) => (
              <Slider
                label={light}
                value={config().snake.head[index()] ?? 0}
                min={0}
                max={1}
                step={0.05}
                title={
                  index() === 1
                    ? "brightness of the head's middle light"
                    : `brightness of the head's ${light.toLowerCase()} light; at 0 the head has no ${light.toLowerCase()} light`
                }
                onChange={(level) => setHead(index(), level)}
              />
            )}
          </For>
          <label class={styles.toggle}>
            <input
              type="checkbox"
              checked={config().snake.gap}
              onChange={(event) => setSnake({ gap: event.currentTarget.checked })}
            />
            Blank space between head and tail
          </label>
          <h3>Tail</h3>
          <Slider
            label="Brightness"
            title="brightness of the queue while it is pulled in"
            value={config().snake.tail}
            min={0}
            max={1}
            step={0.05}
            onChange={(tail) => setSnake({ tail })}
          />
          <h3>Timing</h3>
          <Slider
            label="Fade out ms"
            title="how long the old queue takes to go dark"
            value={config().snake.fade_out_ms}
            min={10}
            max={1500}
            step={10}
            onChange={(fade_out_ms) => setSnake({ fade_out_ms })}
          />
          <Slider
            label="Step ms"
            title="the pace of the rest: how long the head, and then the wave, takes to move on one light; each light rises over seven steps"
            value={config().snake.step_ms}
            min={20}
            max={400}
            step={5}
            onChange={(step_ms) => setSnake({ step_ms })}
          />
          <p class={styles.note}>
            {`The change takes ${(changeMs() / 1000).toFixed(2)} s in ${
              rendering()?.steps.length === 1
                ? "one program"
                : `${String(rendering()?.steps.length ?? 0)} programs`
            }.`}
          </p>
          <details>
            <summary>Programs the service writes</summary>
            <For each={rendering()?.steps ?? []}>
              {(step, index) => (
                <Program
                  title={`Change, part ${String(index() + 1)} · ${(step.ms / 1000).toFixed(2)} s`}
                  text={step.program}
                />
              )}
            </For>
            <Show when={rendering()} keyed>
              {(current) => <Program title="Then, held" text={current.steady} />}
            </Show>
          </details>
        </section>

        <section>
          <h2>Clearing lights</h2>
          <p class={styles.note}>
            A session whose turn has ended keeps its light until you have looked at it in the
            desktop app, and then for the minutes below. That covers stopped sessions and ones that
            only ended on a question. A prompt the agent is blocked on, or an error, stays until it
            is dealt with. Any session that has been silent for the days below is dropped, whatever
            its state.
          </p>
          <label class={styles.field}>
            After read, minutes
            <Whole
              value={config().keep_read_minutes}
              min={0}
              max={1440}
              onChange={(keep_read_minutes) => updateConfig({ keep_read_minutes })}
            />
          </label>
          <label class={styles.field}>
            Silent, days
            <Whole
              value={config().abandon_days}
              min={1}
              max={365}
              onChange={(abandon_days) => updateConfig({ abandon_days })}
            />
          </label>
        </section>

        <section>
          <h2>Colors</h2>
          <table class={styles.colors}>
            <thead>
              <tr>
                <th>State</th>
                <th>Hue</th>
                <th>Pick the look</th>
                <th>Sent</th>
              </tr>
            </thead>
            <tbody>
              <For each={STATES}>
                {(state) => (
                  <tr>
                    <td>
                      <Swatch
                        color={config().colors[state]}
                        trueColor={trueColor()}
                        model={model()}
                      />{" "}
                      {state}
                    </td>
                    <td>
                      <HexInput
                        value={config().colors[state]}
                        onChange={(color) => setColor(state, color)}
                      />
                    </td>
                    <td>
                      <input
                        type="color"
                        value={appearanceHex(
                          fromHex(config().colors[state]) ?? [0, 0, 0],
                          model(),
                        ).toLowerCase()}
                        onInput={(event) => {
                          const rgb = deviceColorFor(event.currentTarget.value, model());
                          if (rgb) setColor(state, toHex(rgb));
                        }}
                      />
                    </td>
                    <td>
                      <code>{rendering()?.lit[state]}</code>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
          <p class={styles.note}>
            A state's color sets its hue. "Pick the look" chooses the color you want to see and
            works out the hue for it. "Sent" is that hue scaled so every state looks equally bright.
          </p>
          <div class={styles.row}>
            <For each={props.palettes}>
              {(palette) => (
                <button
                  type="button"
                  class={same(palette.colors, config().colors) ? styles.chosen : undefined}
                  onClick={() => updateConfig({ colors: palette.colors })}
                >
                  <For each={STATES}>
                    {(state) => (
                      <Swatch
                        color={palette.colors[state]}
                        trueColor={trueColor()}
                        model={model()}
                      />
                    )}
                  </For>{" "}
                  {palette.name}
                </button>
              )}
            </For>
          </div>
        </section>

        <section>
          <h2>Brightness</h2>
          <Slider
            label="Overall"
            value={config().brightness}
            min={0}
            max={255}
            step={1}
            onChange={(brightness) => updateConfig({ brightness })}
          />
          <label class={styles.field}>
            Front of queue
            <select
              value={config().front_led}
              onChange={(event) => updateConfig({ front_led: Number(event.currentTarget.value) })}
            >
              <option value={7}>light 7</option>
              <option value={0}>light 0</option>
            </select>
          </label>
          <h2>Equal brightness</h2>
          <p class={styles.note}>
            How bright each die looks at full value, relative to the others. Show the dies on the
            device and move the sliders until the red, green and blue pairs look equally bright.
          </p>
          <For each={["Red", "Green", "Blue"]}>
            {(die, index) => (
              <Slider
                label={die}
                value={config().balance[index()] ?? 0.02}
                min={0.02}
                max={1}
                step={0.01}
                onChange={(value) => setBalance(index(), value)}
              />
            )}
          </For>
          <div class={styles.row}>
            <button type="button" onClick={() => run(diesProgram()) && setMessage(null)}>
              Show dies here
            </button>
            <button type="button" onClick={() => void showDiesOnDevice()}>
              Show dies on device
            </button>
          </div>
        </section>

        <section>
          <h2>Preview look</h2>
          <label class={styles.toggle}>
            <input
              type="checkbox"
              checked={trueColor()}
              onChange={(event) => setTrueColor(event.currentTarget.checked)}
            />
            True color
          </label>
          <Slider
            label="Exposure"
            value={model().exposure}
            min={0.25}
            max={4}
            step={0.05}
            disabled={!trueColor()}
            onChange={(exposure) => setModel((current) => ({ ...current, exposure }))}
          />
          <Slider
            label="Response"
            value={model().response}
            min={0.2}
            max={2.4}
            step={0.05}
            disabled={!trueColor()}
            onChange={(response) => setModel((current) => ({ ...current, response }))}
          />
          <Slider
            label="Diffusion"
            value={diffusion()}
            min={0}
            max={1}
            step={0.05}
            disabled={!trueColor()}
            onChange={setDiffusion}
          />
          <button
            type="button"
            disabled={!trueColor()}
            onClick={() => {
              setModel(DEFAULT_MODEL);
              setDiffusion(DEFAULT_DIFFUSION);
            }}
          >
            Reset
          </button>
          <p class={styles.note}>
            {trueColor()
              ? "How this page draws the lights; nothing here is saved to the service. The defaults were matched against the device by eye. True color models the Pro's WS2816 LEDs: light linear in the value, near single-wavelength dies, white-balanced by the firmware. The model comes from the datasheet, so tune it against the device."
              : "Showing each value as the screen color with the same hex. On the device, dim values are much brighter and mixed colors lean toward their weaker die."}
          </p>
        </section>
      </div>
    </main>
  );
}

function Strip(props: {
  engine: Engine;
  trueColor: boolean;
  model: Model;
  diffusion: number;
  frontLed: number;
}): JSX.Element {
  const [frame, setFrame] = createSignal<RGB[]>(
    Array.from({ length: LED_COUNT }, (): RGB => [0, 0, 0]),
  );

  createEffect(
    () => props.engine,
    (currentEngine) => {
      let request = 0;
      let last = "";
      const tick = () => {
        const next = currentEngine.step(performance.now());
        // Most frames are identical once a program settles; skip the update.
        const signature = next.join();
        if (signature !== last) {
          last = signature;
          setFrame(next);
        }
        request = requestAnimationFrame(tick);
      };
      request = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(request);
    },
  );

  const near = () => (props.frontLed === 0 ? LED_COUNT - 1 : 0);
  return (
    <div class={styles.strip}>
      <div
        class={styles.lights}
        style={{ filter: props.trueColor ? `blur(${String(props.diffusion * 14)}px)` : undefined }}
      >
        <For each={frame()} keyed={false}>
          {(rgb) => {
            const color = () => css(rgb(), props.trueColor, props.model, GAMUT);
            return (
              <i
                style={{
                  background: color(),
                  "box-shadow": props.trueColor ? `0 0 28px 6px ${color()}` : undefined,
                }}
              />
            );
          }}
        </For>
      </div>
      <div class={styles.indexes}>
        <For each={frame()} keyed={false}>
          {(_, led) => (
            <span>
              {led}
              <Show when={led === props.frontLed}>
                <b>front of queue · far from you</b>
              </Show>
              <Show when={led === near()}>
                <b>near you</b>
              </Show>
            </span>
          )}
        </For>
      </div>
    </div>
  );
}

function Swatch(props: { color: string; trueColor: boolean; model: Model }): JSX.Element {
  return (
    <i
      class={styles.swatch}
      style={{
        background: css(fromHex(props.color) ?? [0, 0, 0], props.trueColor, props.model, GAMUT),
      }}
    />
  );
}

function Program(props: { title: string; text: string }): JSX.Element {
  return (
    <figure class={styles.program}>
      <figcaption>
        {props.title}{" "}
        <span class={styles.count}>
          {bytes(props.text)} / {MAX_BYTES} bytes
        </span>
      </figcaption>
      <pre>{props.text}</pre>
    </figure>
  );
}

/** A whole number within a range. */
function Whole(props: {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}): JSX.Element {
  return (
    <input
      type="number"
      min={props.min}
      max={props.max}
      step={1}
      value={props.value}
      onInput={(event) =>
        props.onChange(
          Math.min(
            props.max,
            Math.max(props.min, Math.round(Number(event.currentTarget.value) || 0)),
          ),
        )
      }
    />
  );
}

function Slider(props: {
  label: string;
  title?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  onChange(value: number): void;
}): JSX.Element {
  return (
    <label class={styles.field} title={props.title}>
      {props.label}
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        disabled={props.disabled}
        onInput={(event) => props.onChange(Number(event.currentTarget.value))}
      />
      <output>{props.value}</output>
    </label>
  );
}

/** A hex field that only reports complete, valid colors, so typing never breaks the scene. */
function HexInput(props: { value: string; onChange(color: string): void }): JSX.Element {
  const [text, setText] = createSignal(props.value);
  createEffect(
    () => props.value,
    (value) => {
      setText(value);
    },
  );
  return (
    <input
      class={fromHex(text()) ? styles.hex : `${styles.hex} ${styles.hexBad}`}
      value={text()}
      spellcheck={false}
      onInput={(event) => {
        setText(event.currentTarget.value);
        const rgb = fromHex(event.currentTarget.value);
        if (rgb) props.onChange(toHex(rgb));
      }}
    />
  );
}
