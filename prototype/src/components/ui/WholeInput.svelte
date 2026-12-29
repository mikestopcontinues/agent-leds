<script lang="ts">
  import Minus from "@lucide/svelte/icons/minus";
  import Plus from "@lucide/svelte/icons/plus";
  import styles from "./WholeInput.module.css";

  interface Props {
    id: string;
    label: string;
    value: number;
    min: number;
    max: number;
    unit: string;
    onChange: (value: number) => void;
  }

  let { id, label, value, min, max, unit, onChange }: Props = $props();

  function clamp(next: number): number {
    return Math.min(max, Math.max(min, Math.round(next)));
  }

  function handleInput(event: Event): void {
    const raw = Number((event.currentTarget as HTMLInputElement).value);
    onChange(clamp(Number.isFinite(raw) ? raw : min));
  }
</script>

<div class={styles.field}>
  <label for={id} class={styles.label}>{label}</label>
  <div class={styles.stepper}>
    <button
      type="button"
      class={styles.stepBtn}
      aria-label={`Decrease ${label}`}
      disabled={value <= min}
      onclick={() => onChange(clamp(value - 1))}
    >
      <Minus size={12} strokeWidth={2} aria-hidden="true" />
    </button>
    <input
      {id}
      type="number"
      class={styles.input}
      {min}
      {max}
      step={1}
      {value}
      oninput={handleInput}
    />
    <span class={styles.unit}>{unit}</span>
    <button
      type="button"
      class={styles.stepBtn}
      aria-label={`Increase ${label}`}
      disabled={value >= max}
      onclick={() => onChange(clamp(value + 1))}
    >
      <Plus size={12} strokeWidth={2} aria-hidden="true" />
    </button>
  </div>
</div>
