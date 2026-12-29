<script lang="ts">
  import { appearanceHex, deviceColorFor, fromHex, toHex } from "../color";
  import { STATES, type State } from "../service";
  import type { WorkshopStore } from "../state/workshopStore.svelte";
  import HexInput from "./ui/HexInput.svelte";
  import Swatch from "./ui/Swatch.svelte";
  import styles from "./ColorPanel.module.css";

  interface Props {
    store: WorkshopStore;
  }

  let { store }: Props = $props();

  const paletteCards = $derived.by(() =>
    store.palettes.map((palette) => ({
      ...palette,
      chosen: store.activePaletteName === palette.name,
    })),
  );

  const colorRows = $derived.by(() =>
    STATES.map((state) => {
      const hue = store.config?.colors[state] ?? "#000000";
      const sent = store.rendering?.lit[state] ?? hue;
      const lookHex = appearanceHex(fromHex(hue) ?? [0, 0, 0], store.model).toLowerCase();
      return { state, hue, sent, lookHex };
    }),
  );

  function handleLookPick(state: State, event: Event): void {
    const picked = (event.currentTarget as HTMLInputElement).value;
    const rgb = deviceColorFor(picked, store.model);
    if (rgb) {
      store.setColor(state, toHex(rgb));
    }
  }
</script>

<section class={styles.panel} aria-labelledby="colors-heading">
  <div class={styles.header}>
    <h2 id="colors-heading">Palettes &amp; state colors</h2>
    {#if store.activePaletteName}
      <span class={styles.activeTag}>{store.activePaletteName}</span>
    {:else}
      <span class={styles.customTag}>custom</span>
    {/if}
  </div>

  <div class={styles.palettes} role="group" aria-label="Built-in palettes">
    {#each paletteCards as palette (palette.name)}
      <button
        type="button"
        class={palette.chosen ? `${styles.paletteBtn} ${styles.chosen}` : styles.paletteBtn}
        aria-pressed={palette.chosen}
        onclick={() => store.applyPalette(palette.colors)}
      >
        <span class={styles.pips} aria-hidden="true">
          {#each STATES as state (state)}
            <Swatch
              color={palette.colors[state]}
              trueColor={store.trueColor}
              model={store.model}
              gamut={store.gamut}
              size="sm"
            />
          {/each}
        </span>
        <span>{palette.name}</span>
      </button>
    {/each}
  </div>

  <div class={styles.tableWrap}>
    <table class={styles.table}>
      <thead>
        <tr>
          <th scope="col">State</th>
          <th scope="col">Hue</th>
          <th scope="col">Look</th>
          <th scope="col">Sent (equal)</th>
        </tr>
      </thead>
      <tbody>
        {#each colorRows as row (row.state)}
          <tr>
            <td>
              <span class={styles.stateCell}>
                <Swatch
                  color={row.hue}
                  trueColor={store.trueColor}
                  model={store.model}
                  gamut={store.gamut}
                />
                <span class={styles.stateName}>{row.state}</span>
              </span>
            </td>
            <td>
              <HexInput
                value={row.hue}
                ariaLabel={`${row.state} hue hex`}
                onChange={(color) => store.setColor(row.state, color)}
              />
            </td>
            <td>
              <input
                type="color"
                class={styles.picker}
                aria-label={`Pick perceived look for ${row.state}`}
                value={row.lookHex}
                oninput={(event) => handleLookPick(row.state, event)}
              />
            </td>
            <td>
              <span class={styles.sentCell}>
                <Swatch
                  color={row.sent}
                  trueColor={store.trueColor}
                  model={store.model}
                  gamut={store.gamut}
                  size="sm"
                />
                <code class={styles.sentHex}>{row.sent}</code>
              </span>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <p class={styles.note}>
    A state’s color sets its hue only. “Look” picks the perceived color and solves the linear LED
    hue for it. “Sent” shows what the renderer actually writes so all four states match in
    brightness.
  </p>
</section>
