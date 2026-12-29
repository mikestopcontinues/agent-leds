<script lang="ts">
  import { Tabs } from "bits-ui";
  import Check from "@lucide/svelte/icons/check";
  import Copy from "@lucide/svelte/icons/copy";
  import { toast } from "svelte-sonner";
  import { MAX_PROGRAM_BYTES, MAX_PROGRAM_LINES } from "../state/workshopApi";
  import type { WorkshopStore } from "../state/workshopStore.svelte";
  import ControlSlider from "./ui/ControlSlider.svelte";
  import ControlSwitch from "./ui/ControlSwitch.svelte";
  import styles from "./AnimationPanel.module.css";

  interface Props {
    store: WorkshopStore;
  }

  let { store }: Props = $props();

  let copiedKey = $state<string | null>(null);
  let activeTab = $state("programs");

  const HEAD_LIGHTS = [
    {
      index: 0,
      label: "Head front",
      hint: "Brightness of the leading head LED; set to 0 to omit the front LED.",
    },
    {
      index: 1,
      label: "Head middle",
      hint: "Brightness of the core head LED.",
    },
    {
      index: 2,
      label: "Head back",
      hint: "Brightness of the trailing head LED; set to 0 to omit the back LED.",
    },
  ] as const;

  const textEncoder = new TextEncoder();

  function byteCount(text: string): number {
    return textEncoder.encode(text).length;
  }

  function lineCount(text: string): number {
    return text.length === 0 ? 0 : text.split("\n").length;
  }

  const snake = $derived(store.config?.snake ?? null);

  const compiledPrograms = $derived.by(() => {
    const rendering = store.rendering;
    if (!rendering) return [];
    return [
      ...rendering.steps.map((step, index) => ({
        key: `step-${String(index)}`,
        title: `Change part ${String(index + 1)} · ${(step.ms / 1000).toFixed(2)} s`,
        copyLabel: `Copy change part ${String(index + 1)}`,
        program: step.program,
        bytes: byteCount(step.program),
        lines: lineCount(step.program),
      })),
      {
        key: "steady",
        title: "Steady state (held)",
        copyLabel: "Copy steady program",
        program: rendering.steady,
        bytes: byteCount(rendering.steady),
        lines: lineCount(rendering.steady),
      },
    ];
  });

  async function copyProgram(key: string, text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      copiedKey = key;
      toast.success("Copied LEDS.LED program to clipboard.");
      window.setTimeout(() => {
        if (copiedKey === key) copiedKey = null;
      }, 1500);
    } catch {
      toast.error("Clipboard access unavailable.");
    }
  }
</script>

<section class={styles.panel} aria-labelledby="animation-heading">
  <div class={styles.header}>
    <h2 id="animation-heading">Change animation</h2>
    {#if store.rendering}
      <span class={styles.timingBadge}>
        {(store.changeMs / 1000).toFixed(2)} s ·
        {store.rendering.steps.length === 1
          ? "1 program"
          : `${String(store.rendering.steps.length)} programs`}
      </span>
    {/if}
  </div>

  {#if snake}
    <div class={styles.schematic} aria-hidden="true">
      <div class={styles.schematicCells}>
        {#if snake.head[0] > 0}
          <span class={styles.cell} style={`opacity: ${String(Math.max(0.18, snake.head[0]))}`}>
            F
          </span>
        {/if}
        <span class={styles.cell} style={`opacity: ${String(Math.max(0.18, snake.head[1]))}`}>
          M
        </span>
        {#if snake.head[2] > 0}
          <span class={styles.cell} style={`opacity: ${String(Math.max(0.18, snake.head[2]))}`}>
            B
          </span>
        {/if}
        {#if snake.gap}
          <span class={`${styles.cell} ${styles.cellGap}`}>·</span>
        {/if}
        <span
          class={`${styles.cell} ${styles.cellTail}`}
          style={`opacity: ${String(Math.max(0.2, snake.tail))}`}
        >
          T
        </span>
        <span
          class={`${styles.cell} ${styles.cellTail}`}
          style={`opacity: ${String(Math.max(0.2, snake.tail))}`}
        >
          T
        </span>
      </div>
      <span class={styles.schematicCaption}>
        Head → {snake.gap ? "dark gap → " : ""}dimmed tail → 7-step rise wave
      </span>
    </div>

    <div class={styles.group}>
      <h3>Snake head &amp; tail</h3>
      {#each HEAD_LIGHTS as light (light.index)}
        <ControlSlider
          label={light.label}
          value={snake.head[light.index] ?? 0}
          min={0}
          max={1}
          step={0.05}
          precision={2}
          hint={light.hint}
          onValueChange={(level) => store.setHead(light.index, level)}
        />
      {/each}

      <ControlSwitch
        id="snake-gap"
        label="Blank LED between head and tail"
        checked={snake.gap}
        onCheckedChange={(gap) => store.setSnake({ gap }, true)}
      />

      <ControlSlider
        label="Tail brightness"
        value={snake.tail}
        min={0}
        max={1}
        step={0.05}
        precision={2}
        hint="Brightness of the incoming queue while the head pulls it across the strip."
        onValueChange={(tail) => store.setSnake({ tail })}
      />
    </div>

    <div class={styles.divider}></div>

    <div class={styles.group}>
      <h3>Timing</h3>
      <ControlSlider
        label="Fade out"
        value={snake.fade_out_ms}
        min={10}
        max={1500}
        step={10}
        unit="ms"
        precision={0}
        hint="How long the previous queue takes to fade to dark before the head enters."
        onValueChange={(fade_out_ms) => store.setSnake({ fade_out_ms })}
      />
      <ControlSlider
        label="Step pace"
        value={snake.step_ms}
        min={20}
        max={400}
        step={5}
        unit="ms"
        precision={0}
        hint="Time for the head (and then the rise wave crest) to advance by one LED."
        onValueChange={(step_ms) => store.setSnake({ step_ms })}
      />
    </div>

    <div class={styles.divider}></div>

    <Tabs.Root bind:value={activeTab} class={styles.tabs}>
      <Tabs.List class={styles.tabList} aria-label="Firmware output and config diff">
        <Tabs.Trigger value="programs" class={styles.tabTrigger}>Compiled programs</Tabs.Trigger>
        <Tabs.Trigger value="diff" class={styles.tabTrigger}>
          Live diff
          {#if store.unsavedDiffs.length > 0}
            <span class={styles.diffCount}>{store.unsavedDiffs.length}</span>
          {/if}
        </Tabs.Trigger>
      </Tabs.List>

      <Tabs.Content value="programs" class={styles.tabBody}>
        {#each compiledPrograms as item (item.key)}
          <figure class={styles.program}>
            <figcaption class={styles.programHead}>
              <span>{item.title}</span>
              <span class={styles.programMeta}>
                <span>
                  {item.bytes}/{MAX_PROGRAM_BYTES} B · {item.lines}/{MAX_PROGRAM_LINES} ln
                </span>
                <button
                  type="button"
                  class={styles.copyBtn}
                  aria-label={item.copyLabel}
                  onclick={() => void copyProgram(item.key, item.program)}
                >
                  {#if copiedKey === item.key}
                    <Check size={12} strokeWidth={2.2} aria-hidden="true" />
                  {:else}
                    <Copy size={12} strokeWidth={1.85} aria-hidden="true" />
                  {/if}
                </button>
              </span>
            </figcaption>
            <pre class={styles.code}>{item.program}</pre>
          </figure>
        {/each}
      </Tabs.Content>

      <Tabs.Content value="diff" class={styles.tabBody}>
        {#if store.unsavedDiffs.length === 0}
          <p class={styles.emptyDiff}>
            Draft settings match the service’s saved configuration exactly.
          </p>
        {:else}
          <ul class={styles.diffList}>
            {#each store.unsavedDiffs as diff (diff.label)}
              <li class={styles.diffRow}>
                <span class={styles.diffLabel}>{diff.label}</span>
                <span class={styles.diffValues}>
                  <code class={styles.diffOld}>{diff.saved}</code>
                  <span class={styles.diffArrow} aria-hidden="true">→</span>
                  <code class={styles.diffNew}>{diff.current}</code>
                </span>
              </li>
            {/each}
          </ul>
        {/if}
      </Tabs.Content>
    </Tabs.Root>
  {/if}
</section>
