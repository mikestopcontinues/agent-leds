<script lang="ts">
  import { css, fromHex, type Gamut, type Model } from "../../color";
  import styles from "./Swatch.module.css";

  interface Props {
    color: string;
    trueColor: boolean;
    model: Model;
    gamut: Gamut;
    size?: "sm" | "md";
  }

  let { color, trueColor, model, gamut, size = "md" }: Props = $props();

  const resolved = $derived(css(fromHex(color) ?? [0, 0, 0], trueColor, model, gamut));
</script>

<span
  class={size === "sm" ? `${styles.swatch} ${styles.sm}` : styles.swatch}
  style={`background: ${resolved}; ${trueColor ? `box-shadow: 0 0 8px ${resolved};` : ""}`}
  aria-hidden="true"
></span>
