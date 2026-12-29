<script lang="ts">
  import BrushCleaning from "@lucide/svelte/icons/brush-cleaning";
  import Plus from "@lucide/svelte/icons/plus";
  import X from "@lucide/svelte/icons/x";
  import { LED_COUNT } from "../engine";
  import { STATES, isState, type State } from "../service";
  import { PRESETS } from "../state/workshopApi";
  import type { WorkshopStore } from "../state/workshopStore.svelte";
  import ControlSelect, { type SelectOption } from "./ui/ControlSelect.svelte";
  import Swatch from "./ui/Swatch.svelte";
  import styles from "./QueuePanel.module.css";

  interface Props {
    store: WorkshopStore;
  }

  let { store }: Props = $props();

  const STATE_OPTIONS: readonly SelectOption[] = STATES.map((state) => ({
    value: state,
    label: state,
  }));

  const SHORTCUT_KEYS: Readonly<Record<State, string>> = {
    error: "1",
    question: "2",
    stopped: "3",
    working: "4",
  };

  const hasNonWorking = $derived(store.items.some((item) => item.state !== "working"));
  const usedSlots = $derived(Math.min(LED_COUNT, store.items.length));
</script>

<section class={styles.panel} aria-labelledby="queue-heading">
  <div class={styles.header}>
    <h2 id="queue-heading">Queue simulator</h2>
    <div class={styles.slotBadge}>
      <span>{usedSlots} / {LED_COUNT} LEDs</span>
      {#if store.overflowCount > 0}
        <span class={styles.overflowTag}>+{store.overflowCount} hidden</span>
      {/if}
    </div>
  </div>

  <div class={styles.triggerGrid}>
    {#each STATES as state (state)}
      <button type="button" class={styles.triggerBtn} onclick={() => store.addItem(state)}>
        <Swatch
          color={store.config?.colors[state] ?? "#000000"}
          trueColor={store.trueColor}
          model={store.model}
          gamut={store.gamut}
        />
        <Plus size={12} strokeWidth={2.2} aria-hidden="true" />
        <span class={styles.triggerName}>{state}</span>
        <kbd>{SHORTCUT_KEYS[state]}</kbd>
      </button>
    {/each}
  </div>

  <div class={styles.presetRow}>
    <span class={styles.subLabel}>Presets</span>
    <div class={styles.presets}>
      {#each PRESETS as preset (preset.name)}
        <button
          type="button"
          class={styles.presetBtn}
          onclick={() => store.applyPreset(preset.states)}
        >
          {preset.name}
        </button>
      {/each}
      <button
        type="button"
        class={styles.presetBtn}
        disabled={!hasNonWorking}
        onclick={() => store.dismissNonWorking()}
        title="Clear every light that is not working (matches agent-leds dismiss)"
      >
        <BrushCleaning size={12} strokeWidth={1.85} aria-hidden="true" />
        Dismiss
      </button>
    </div>
  </div>

  <ol class={styles.list} aria-label="Simulated session queue">
    {#each store.orderedItems as entry, index (entry.id)}
      <li class={index >= LED_COUNT ? `${styles.item} ${styles.itemOverflow}` : styles.item}>
        <span class={styles.rank}>{index + 1}</span>
        <Swatch
          color={store.config?.colors[entry.state] ?? "#000000"}
          trueColor={store.trueColor}
          model={store.model}
          gamut={store.gamut}
        />
        <ControlSelect
          value={entry.state}
          options={STATE_OPTIONS}
          ariaLabel={`Session ${String(index + 1)} state`}
          compact
          onValueChange={(next) => {
            if (isState(next)) {
              store.updateItemState(entry.id, next);
            }
          }}
        />
        {#if index >= LED_COUNT}
          <span class={styles.hiddenLabel}>overflow</span>
        {/if}
        <button
          type="button"
          class={styles.removeBtn}
          aria-label={`Remove ${entry.state} session`}
          onclick={() => store.removeItem(entry.id)}
        >
          <X size={13} strokeWidth={2} aria-hidden="true" />
        </button>
      </li>
    {:else}
      <li class={styles.empty}>Queue is empty — all eight LEDs stay dark.</li>
    {/each}
  </ol>

  <p class={styles.note}>
    Test queue for this workshop only. Adding or mutating a session plays the exact transition the
    daemon writes: a snake for states needing attention, a quiet wave for everything else.
  </p>
</section>
