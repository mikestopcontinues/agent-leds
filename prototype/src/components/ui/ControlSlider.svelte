<script lang="ts">
  import { Slider, Tooltip } from "bits-ui";
  import Info from "@lucide/svelte/icons/info";
  import styles from "./ControlSlider.module.css";

  interface Props {
    label: string;
    value: number;
    min: number;
    max: number;
    step: number;
    unit?: string;
    precision?: number;
    hint?: string;
    disabled?: boolean;
    accentColor?: string;
    onValueChange: (value: number) => void;
  }

  let {
    label,
    value,
    min,
    max,
    step,
    unit = "",
    precision,
    hint,
    disabled = false,
    accentColor,
    onValueChange,
  }: Props = $props();

  const formattedValue = $derived.by(() => {
    const decimals = precision ?? (step < 1 ? (step < 0.1 ? 2 : 2) : 0);
    const num = decimals > 0 ? value.toFixed(decimals) : String(Math.round(value));
    return unit ? `${num} ${unit}` : num;
  });
</script>

<div class={styles.field} data-disabled={disabled ? "" : undefined}>
  <div class={styles.labelRow}>
    <span class={styles.label}>{label}</span>
    {#if hint}
      <Tooltip.Root>
        <Tooltip.Trigger type="button" class={styles.hintTrigger} aria-label={`About ${label}`}>
          <Info size={13} strokeWidth={1.75} aria-hidden="true" />
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content class={styles.tooltip} sideOffset={6}>
            {hint}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    {/if}
  </div>

  <Slider.Root
    type="single"
    {value}
    {min}
    {max}
    {step}
    {disabled}
    {onValueChange}
    class={styles.slider}
  >
    {#snippet children({ thumbItems })}
      <span class={styles.track}>
        <Slider.Range
          class={styles.range}
          style={accentColor ? `background: ${accentColor}` : undefined}
        />
      </span>
      {#each thumbItems as thumb (thumb.index)}
        <Slider.Thumb index={thumb.index} aria-label={label} class={styles.thumb} />
      {/each}
    {/snippet}
  </Slider.Root>

  <output class={styles.readout}>{formattedValue}</output>
</div>
