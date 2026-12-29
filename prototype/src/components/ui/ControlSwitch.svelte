<script lang="ts">
  import { Switch } from "bits-ui";
  import styles from "./ControlSwitch.module.css";

  interface Props {
    id: string;
    label: string;
    description?: string;
    checked: boolean;
    disabled?: boolean;
    onCheckedChange: (checked: boolean) => void;
  }

  let { id, label, description, checked, disabled = false, onCheckedChange }: Props = $props();
</script>

<div class={styles.row} data-disabled={disabled ? "" : undefined}>
  <div class={styles.copy}>
    <label for={id} class={styles.label}>{label}</label>
    {#if description}
      <span class={styles.desc}>{description}</span>
    {/if}
  </div>
  <Switch.Root {id} {checked} {disabled} {onCheckedChange} class={styles.root}>
    <Switch.Thumb class={styles.thumb} />
  </Switch.Root>
</div>
