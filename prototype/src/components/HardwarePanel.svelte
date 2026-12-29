<script lang="ts">
  import Cpu from "@lucide/svelte/icons/cpu";
  import Eye from "@lucide/svelte/icons/eye";
  import type { WorkshopStore } from "../state/workshopStore.svelte";
  import ControlSelect, { type SelectOption } from "./ui/ControlSelect.svelte";
  import ControlSlider from "./ui/ControlSlider.svelte";
  import WholeInput from "./ui/WholeInput.svelte";
  import styles from "./HardwarePanel.module.css";

  interface Props {
    store: WorkshopStore;
  }

  let { store }: Props = $props();

  const FRONT_LED_OPTIONS: readonly SelectOption[] = [
    { value: "7", label: "LED 7 · far from you" },
    { value: "0", label: "LED 0 · near you" },
  ];

  const DIES = [
    { index: 0, label: "Red die", accent: "#ff4d5a" },
    { index: 1, label: "Green die", accent: "#39e57c" },
    { index: 2, label: "Blue die", accent: "#4d88ff" },
  ] as const;
</script>

<section class={styles.panel} aria-labelledby="hardware-heading">
  <div class={styles.header}>
    <h2 id="hardware-heading">Hardware &amp; die balance</h2>
  </div>

  {#if store.config}
    <div class={styles.group}>
      <ControlSlider
        label="Overall brightness"
        value={store.config.brightness}
        min={0}
        max={255}
        step={1}
        precision={0}
        hint="Global hardware PWM ceiling written as `brightness N` when below 255."
        onValueChange={(brightness) => store.updateConfig({ brightness })}
      />

      <div class={styles.selectRow}>
        <span class={styles.selectLabel}>Front of queue</span>
        <ControlSelect
          value={String(store.config.front_led)}
          options={FRONT_LED_OPTIONS}
          ariaLabel="Front of queue LED"
          onValueChange={(value) => store.updateConfig({ front_led: Number(value) }, true)}
        />
      </div>
    </div>

    <div class={styles.divider}></div>

    <div class={styles.group}>
      <h3>Equal-brightness die weights</h3>
      <p class={styles.note}>
        Relative perceived brightness of each WS2816 die at full power. Show the dies on your device
        and adjust until the red, green, and blue pairs match.
      </p>

      {#each DIES as die (die.index)}
        <ControlSlider
          label={die.label}
          value={store.config.balance[die.index] ?? 0.02}
          min={0.02}
          max={1}
          step={0.01}
          precision={2}
          accentColor={die.accent}
          onValueChange={(value) => store.setBalance(die.index, value)}
        />
      {/each}

      <div class={styles.btnRow}>
        <button type="button" class={styles.btn} onclick={() => store.showDiesHere()}>
          <Eye size={13} strokeWidth={1.85} aria-hidden="true" />
          Show dies here
        </button>
        <button
          type="button"
          class={styles.btn}
          disabled={store.busyAction !== null}
          onclick={() => void store.showDiesOnDevice()}
        >
          <Cpu size={13} strokeWidth={1.85} aria-hidden="true" />
          {store.busyAction === "dies" ? "Sending…" : "Show dies on device"}
        </button>
      </div>
    </div>

    <div class={styles.divider}></div>

    <div class={styles.group}>
      <h3>Clearing lights</h3>
      <p class={styles.note}>
        Stopped sessions and weak questions stay lit after you read them for the minutes below. Any
        silent session clears after the abandon window.
      </p>
      <WholeInput
        id="keep-read-minutes"
        label="Keep after read"
        value={store.config.keep_read_minutes}
        min={0}
        max={1440}
        unit="min"
        onChange={(keep_read_minutes) => store.updateConfig({ keep_read_minutes }, true)}
      />
      <WholeInput
        id="abandon-days"
        label="Silent abandon"
        value={store.config.abandon_days}
        min={1}
        max={365}
        unit="days"
        onChange={(abandon_days) => store.updateConfig({ abandon_days }, true)}
      />
    </div>
  {/if}
</section>
