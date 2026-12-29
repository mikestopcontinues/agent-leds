<script lang="ts">
  import { Select } from "bits-ui";
  import Check from "@lucide/svelte/icons/check";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import styles from "./ControlSelect.module.css";

  export interface SelectOption {
    readonly value: string;
    readonly label: string;
  }

  interface Props {
    value: string;
    options: readonly SelectOption[];
    ariaLabel: string;
    compact?: boolean;
    onValueChange: (value: string) => void;
  }

  let { value, options, ariaLabel, compact = false, onValueChange }: Props = $props();

  const selectedLabel = $derived(options.find((option) => option.value === value)?.label ?? value);
</script>

<Select.Root
  type="single"
  {value}
  items={options.map((option) => ({ value: option.value, label: option.label }))}
  {onValueChange}
>
  <Select.Trigger
    aria-label={ariaLabel}
    class={compact ? `${styles.trigger} ${styles.compact}` : styles.trigger}
  >
    <span class={styles.triggerText}>{selectedLabel}</span>
    <ChevronDown size={14} strokeWidth={1.75} class={styles.chevron} aria-hidden="true" />
  </Select.Trigger>
  <Select.Portal>
    <Select.Content class={styles.content} sideOffset={4}>
      <Select.Viewport class={styles.viewport}>
        {#each options as option (option.value)}
          <Select.Item value={option.value} label={option.label} class={styles.item}>
            {#snippet children({ selected })}
              <span class={styles.itemLabel}>{option.label}</span>
              {#if selected}
                <Check size={13} strokeWidth={2} class={styles.check} aria-hidden="true" />
              {/if}
            {/snippet}
          </Select.Item>
        {/each}
      </Select.Viewport>
    </Select.Content>
  </Select.Portal>
</Select.Root>
