<script lang="ts">
  import RotateCcw from "@lucide/svelte/icons/rotate-ccw";
  import type { WorkshopStore } from "../state/workshopStore.svelte";
  import ControlSlider from "./ui/ControlSlider.svelte";
  import ControlSwitch from "./ui/ControlSwitch.svelte";
  import styles from "./PreviewLookPanel.module.css";

  interface Props {
    store: WorkshopStore;
  }

  let { store }: Props = $props();
</script>

<section class={styles.panel} aria-labelledby="preview-look-heading">
  <div class={styles.header}>
    <h2 id="preview-look-heading">Monitor optics model</h2>
    <span class={styles.localTag}>Local preview only</span>
  </div>

  <ControlSwitch
    id="true-color-toggle"
    label="WS2816 True Color"
    description="Models linear PWM response, narrow-band LED dies, and frosted acrylic diffusion."
    checked={store.trueColor}
    onCheckedChange={(enabled) => store.setTrueColor(enabled)}
  />

  <div class={styles.sliders}>
    <ControlSlider
      label="Exposure"
      value={store.model.exposure}
      min={0.25}
      max={4}
      step={0.05}
      precision={2}
      disabled={!store.trueColor}
      hint="Scales simulated LED luminance to match ambient room brightness."
      onValueChange={(exposure) => store.setExposure(exposure)}
    />

    <ControlSlider
      label="Response curve"
      value={store.model.response}
      min={0.2}
      max={2.4}
      step={0.05}
      precision={2}
      disabled={!store.trueColor}
      hint="Exponent mapping PWM values to emitted light (1.0 is datasheet linear; 0.6 matched by eye)."
      onValueChange={(response) => store.setResponse(response)}
    />

    <ControlSlider
      label="Acrylic diffusion"
      value={store.diffusion}
      min={0}
      max={1}
      step={0.05}
      precision={2}
      disabled={!store.trueColor}
      hint="Gaussian spread across the frosted card edge diffuser."
      onValueChange={(diffusion) => store.setDiffusion(diffusion)}
    />
  </div>

  <div class={styles.footer}>
    <button
      type="button"
      class={styles.resetBtn}
      disabled={!store.isPreviewLookCustom}
      onclick={() => store.resetPreviewLook()}
    >
      <RotateCcw size={13} strokeWidth={1.85} aria-hidden="true" />
      Reset optics
    </button>
    <span class={styles.persistedHint}>Saved locally in browser</span>
  </div>

  <p class={styles.note}>
    {#if store.trueColor}
      Never written to <code>config.toml</code>. Defaults (response 0.60, diffusion 0.20) were
      matched against a SidePulse Pro by eye — tune them to your room lighting.
    {:else}
      Raw hex mode shows each firmware value as an unmodified screen color. On the card, dim values
      appear noticeably brighter and mixed hues lean toward their weaker die.
    {/if}
  </p>
</section>
