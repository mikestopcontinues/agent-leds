<script lang="ts">
  import { Tooltip } from "bits-ui";
  import Cpu from "@lucide/svelte/icons/cpu";
  import Keyboard from "@lucide/svelte/icons/keyboard";
  import Pause from "@lucide/svelte/icons/pause";
  import Play from "@lucide/svelte/icons/play";
  import RotateCcw from "@lucide/svelte/icons/rotate-ccw";
  import Save from "@lucide/svelte/icons/save";
  import Sparkles from "@lucide/svelte/icons/sparkles";
  import Terminal from "@lucide/svelte/icons/terminal";
  import { ElementSize } from "runed";
  import { css, toHex, type RGB } from "../color";
  import { LED_COUNT } from "../engine";
  import type { WorkshopStore } from "../state/workshopStore.svelte";
  import styles from "./StripStage.module.css";

  interface Props {
    store: WorkshopStore;
    onOpenDialog: (tab: "shortcuts" | "sandbox") => void;
  }

  let { store, onOpenDialog }: Props = $props();

  let stripEl = $state<HTMLDivElement | null>(null);
  const stripSize = new ElementSize(() => stripEl);

  function attachStrip(node: HTMLDivElement): () => void {
    stripEl = node;
    return () => {
      if (stripEl === node) stripEl = null;
    };
  }

  const frontLed = $derived(store.config?.front_led ?? 7);
  const nearLed = $derived(frontLed === 0 ? LED_COUNT - 1 : 0);

  const diffusionPx = $derived(
    store.trueColor
      ? store.diffusion * Math.max(8, Math.min(15, (stripSize.width || 680) / 48))
      : 0,
  );

  const playbackLabel = $derived.by(() => {
    if (!store.documentVisible) return "Paused · tab hidden";
    if (store.playbackKind === "transition") {
      return `Playing transition · ${(store.changeMs / 1000).toFixed(2)} s`;
    }
    if (store.playbackKind === "dies") return "RGB die balance test";
    if (store.playbackKind === "sandbox") return "Custom program";
    return "Steady queue";
  });

  const ledCells = $derived.by(() =>
    store.frame.map((rgb: RGB, led: number) => ({
      led,
      color: css(rgb, store.trueColor, store.model, store.gamut),
      hex: toHex(rgb),
      slotState: store.ledSlotStates[led] ?? null,
      lit: rgb[0] > 0 || rgb[1] > 0 || rgb[2] > 0,
    })),
  );
</script>

<section class={styles.stage} aria-label="SidePulse Pro live hardware preview">
  <div class={styles.telemetry}>
    <div class={styles.telemetryLeft}>
      <span
        class={
          store.playbackKind === "transition" ? `${styles.pill} ${styles.pillActive}` : styles.pill
        }
      >
        {#if !store.documentVisible}
          <Pause size={12} strokeWidth={2} aria-hidden="true" />
        {:else if store.playbackKind === "transition"}
          <Sparkles size={12} strokeWidth={2} aria-hidden="true" />
        {:else}
          <span class={styles.liveDot} aria-hidden="true"></span>
        {/if}
        {playbackLabel}
      </span>

      <span class={styles.metaChip}>
        {store.gamut === "p3" ? "Display P3" : "sRGB"}
      </span>

      <span class={styles.metaChip}>
        {store.trueColor ? "WS2816 True Color" : "Raw Hex"}
      </span>
    </div>

    <div class={styles.telemetryRight}>
      {#if store.deviceHoldRemaining > 0}
        <span class={`${styles.pill} ${styles.pillDevice}`} role="status">
          <Cpu size={12} strokeWidth={2} aria-hidden="true" />
          On device · {store.deviceHoldRemaining} s
        </span>
      {/if}

      <span
        class={store.isUnsaved ? `${styles.pill} ${styles.pillDirty}` : styles.pillSaved}
        role="status"
      >
        {#if store.isUnsaved}
          {store.unsavedDiffs.length === 1
            ? "1 unsaved change"
            : `${String(store.unsavedDiffs.length)} unsaved changes`}
        {:else}
          Synced with service
        {/if}
      </span>
    </div>
  </div>

  <div class={styles.hardwareBezel}>
    <div class={styles.orientationBar}>
      <span class={styles.edgeLabel}>
        {#if frontLed === 0}
          <strong class={styles.edgeStrong}>Front of queue</strong> · far from you
        {:else}
          Near you
        {/if}
      </span>
      <span class={styles.hardwareMark}>SIDEPULSE PRO · 8× WS2816</span>
      <span class={styles.edgeLabel}>
        {#if frontLed === 7}
          <strong class={styles.edgeStrong}>Front of queue</strong> · far from you
        {:else}
          Near you
        {/if}
      </span>
    </div>

    <div class={styles.diffuserHousing} {@attach attachStrip}>
      <div
        class={styles.opticsBloom}
        style={store.trueColor ? `filter: blur(${diffusionPx.toFixed(1)}px);` : undefined}
        aria-hidden="true"
      >
        {#each ledCells as cell (cell.led)}
          <span
            class={styles.bloomCell}
            style={
              cell.lit
                ? `background: ${cell.color}; box-shadow: 0 0 28px 6px ${cell.color};`
                : undefined
            }
          ></span>
        {/each}
      </div>

      <div class={styles.ledRow}>
        {#each ledCells as cell (cell.led)}
          <Tooltip.Root>
            <Tooltip.Trigger
              type="button"
              class={styles.ledButton}
              aria-label={`LED ${String(cell.led)}, ${cell.slotState ?? "dark"}, ${cell.hex}`}
            >
              <span
                class={cell.lit ? `${styles.ledFace} ${styles.ledLit}` : styles.ledFace}
                style={
                  cell.lit
                    ? `background: ${cell.color}; ${store.trueColor ? `box-shadow: 0 0 16px 2px ${cell.color};` : ""}`
                    : undefined
                }
              ></span>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content class={styles.ledTooltip} sideOffset={8}>
                <div class={styles.tooltipHead}>
                  <strong>LED {cell.led}</strong>
                  <span>
                    {cell.led === frontLed
                      ? "Front of queue"
                      : cell.led === nearLed
                        ? "Near end"
                        : "Strip slot"}
                  </span>
                </div>
                <div class={styles.tooltipMeta}>
                  <span>Slot</span>
                  <code>{cell.slotState ?? "off"}</code>
                </div>
                <div class={styles.tooltipMeta}>
                  <span>Firmware RGB</span>
                  <code>{cell.hex}</code>
                </div>
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
        {/each}
      </div>

      {#if store.playbackKind === "transition"}
        <div class={styles.progressTrack} aria-hidden="true">
          <div
            class={styles.progressFill}
            style={`transform: scaleX(${store.playbackProgress.toFixed(3)})`}
          ></div>
        </div>
      {/if}
    </div>

    <div class={styles.legendRow} aria-hidden="true">
      {#each ledCells as cell (cell.led)}
        <div class={styles.legendCell}>
          <span class={styles.ledIndex}>
            {cell.led}
            {#if cell.led === frontLed}
              <span class={styles.frontMarker}>F</span>
            {:else if cell.led === nearLed}
              <span class={styles.nearMarker}>N</span>
            {/if}
          </span>
          <span class={styles.ledState}>{cell.slotState ?? "—"}</span>
        </div>
      {/each}
    </div>
  </div>

  <div class={styles.actionBar}>
    <div class={styles.actionGroup}>
      <button type="button" class={styles.btn} onclick={() => store.replay()}>
        <Play size={14} strokeWidth={2} aria-hidden="true" />
        <span>Replay</span>
        <kbd>R</kbd>
      </button>

      <button
        type="button"
        class={styles.btn}
        disabled={store.busyAction !== null}
        onclick={() => void store.showOnDevice()}
      >
        <Cpu size={14} strokeWidth={1.85} aria-hidden="true" />
        <span>{store.busyAction === "device" ? "Sending…" : "Show on device"}</span>
        <kbd>D</kbd>
      </button>

      <button type="button" class={styles.btnGhost} onclick={() => onOpenDialog("sandbox")}>
        <Terminal size={14} strokeWidth={1.85} aria-hidden="true" />
        <span>Sandbox</span>
      </button>

      <button
        type="button"
        class={styles.btnGhost}
        onclick={() => onOpenDialog("shortcuts")}
        aria-label="Keyboard shortcuts"
      >
        <Keyboard size={14} strokeWidth={1.85} aria-hidden="true" />
        <kbd>?</kbd>
      </button>
    </div>

    <div class={styles.actionGroup}>
      <button
        type="button"
        class={styles.btn}
        disabled={!store.isUnsaved || store.busyAction !== null}
        onclick={() => store.revert()}
      >
        <RotateCcw size={14} strokeWidth={1.85} aria-hidden="true" />
        <span>Revert</span>
      </button>

      <button
        type="button"
        class={styles.btnPrimary}
        disabled={!store.isUnsaved || store.busyAction !== null}
        onclick={() => void store.save()}
      >
        <Save size={14} strokeWidth={2} aria-hidden="true" />
        <span>
          {#if store.busyAction === "save"}
            Saving…
          {:else if store.isUnsaved}
            Save to service ({store.unsavedDiffs.length})
          {:else}
            Saved
          {/if}
        </span>
      </button>
    </div>
  </div>

  {#if store.statusMessage}
    <p
      class={store.statusMessage.bad ? `${styles.statusBanner} ${styles.bad}` : styles.statusBanner}
      role={store.statusMessage.bad ? "alert" : "status"}
    >
      {store.statusMessage.text}
    </p>
  {/if}
</section>
