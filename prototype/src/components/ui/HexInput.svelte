<script lang="ts">
  import { fromHex, toHex } from "../../color";
  import styles from "./HexInput.module.css";

  interface Props {
    value: string;
    ariaLabel: string;
    onChange: (color: string) => void;
  }

  let { value, ariaLabel, onChange }: Props = $props();

  // Keep draft text synchronized with external value updates (e.g. palette click or revert)
  // while letting the user type partial hex strings without breaking the live scene.
  let draft = $state<string | null>(null);
  const shown = $derived(draft ?? value);
  const isValid = $derived(fromHex(shown) !== null);

  function handleInput(event: Event): void {
    const next = (event.currentTarget as HTMLInputElement).value;
    draft = next;
    const rgb = fromHex(next);
    if (rgb) {
      onChange(toHex(rgb));
    }
  }

  function handleBlur(): void {
    draft = null;
  }
</script>

<input
  type="text"
  class={isValid ? styles.hex : `${styles.hex} ${styles.invalid}`}
  value={shown}
  aria-label={ariaLabel}
  aria-invalid={!isValid}
  spellcheck="false"
  autocomplete="off"
  maxlength={7}
  oninput={handleInput}
  onblur={handleBlur}
/>
