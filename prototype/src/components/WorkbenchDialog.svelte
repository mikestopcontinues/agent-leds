<script lang="ts">
  import { Dialog, Tabs } from "bits-ui";
  import Cpu from "@lucide/svelte/icons/cpu";
  import Play from "@lucide/svelte/icons/play";
  import X from "@lucide/svelte/icons/x";
  import { MAX_PROGRAM_BYTES, MAX_PROGRAM_LINES } from "../state/workshopApi";
  import type { WorkshopStore } from "../state/workshopStore.svelte";
  import styles from "./WorkbenchDialog.module.css";

  interface Props {
    store: WorkshopStore;
    open: boolean;
    tab: "shortcuts" | "sandbox";
    onOpenChange: (open: boolean) => void;
    onTabChange: (tab: "shortcuts" | "sandbox") => void;
  }

  let { store, open, tab, onOpenChange, onTabChange }: Props = $props();

  let draftProgram = $state<string | null>(null);
  const programText = $derived(draftProgram ?? store.sandboxProgram);

  const encoder = new TextEncoder();
  const byteCount = $derived(encoder.encode(programText).length);
  const lineCount = $derived(programText.length === 0 ? 0 : programText.split("\n").length);
  const overLimit = $derived(byteCount > MAX_PROGRAM_BYTES || lineCount > MAX_PROGRAM_LINES);

  const SHORTCUTS = [
    { keys: ["1"], description: "Add an error session and announce snake" },
    { keys: ["2"], description: "Add a question session and announce snake" },
    { keys: ["3"], description: "Add a stopped session and announce snake" },
    { keys: ["4"], description: "Add a working session (quiet wave)" },
    { keys: ["R"], description: "Replay the current transition animation" },
    { keys: ["D"], description: "Show current scene on SidePulse Pro (10 s)" },
    { keys: ["T"], description: "Toggle WS2816 True Color vs. raw hex preview" },
    { keys: ["⌘", "S"], description: "Save unsaved changes to the daemon" },
    { keys: ["?"], description: "Open keyboard shortcuts and sandbox" },
  ] as const;

  function handleTabChange(next: string): void {
    if (next === "shortcuts" || next === "sandbox") {
      onTabChange(next);
    }
  }
</script>

<Dialog.Root {open} {onOpenChange}>
  <Dialog.Portal>
    <Dialog.Overlay class={styles.overlay} />
    <Dialog.Content class={styles.content}>
      <div class={styles.header}>
        <div>
          <Dialog.Title class={styles.title}>Workbench utilities</Dialog.Title>
          <Dialog.Description class={styles.description}>
            Keyboard shortcuts and a direct <code>LEDS.LED</code> firmware sandbox.
          </Dialog.Description>
        </div>
        <Dialog.Close class={styles.closeBtn} aria-label="Close dialog">
          <X size={16} strokeWidth={2} aria-hidden="true" />
        </Dialog.Close>
      </div>

      <Tabs.Root value={tab} onValueChange={handleTabChange} class={styles.tabs}>
        <Tabs.List class={styles.tabList}>
          <Tabs.Trigger value="shortcuts" class={styles.tabTrigger}>
            Keyboard shortcuts
          </Tabs.Trigger>
          <Tabs.Trigger value="sandbox" class={styles.tabTrigger}>LEDS.LED sandbox</Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="shortcuts" class={styles.tabBody}>
          <ul class={styles.shortcutList}>
            {#each SHORTCUTS as shortcut (shortcut.description)}
              <li class={styles.shortcutRow}>
                <span>{shortcut.description}</span>
                <span class={styles.keyCombo}>
                  {#each shortcut.keys as key (key)}
                    <kbd>{key}</kbd>
                  {/each}
                </span>
              </li>
            {/each}
          </ul>
        </Tabs.Content>

        <Tabs.Content value="sandbox" class={styles.tabBody}>
          <div class={styles.sandboxMeta}>
            <label for="sandbox-program" class={styles.sandboxLabel}>Raw firmware program</label>
            <span class={overLimit ? `${styles.counter} ${styles.counterOver}` : styles.counter}>
              {byteCount}/{MAX_PROGRAM_BYTES} B · {lineCount}/{MAX_PROGRAM_LINES} lines
            </span>
          </div>

          <textarea
            id="sandbox-program"
            class={styles.textarea}
            rows={7}
            spellcheck="false"
            value={programText}
            oninput={(event) => {
              draftProgram = (event.currentTarget as HTMLTextAreaElement).value;
            }}
          ></textarea>

          {#if store.sandboxError}
            <p class={styles.error} role="alert">Firmware parse error: {store.sandboxError}</p>
          {/if}

          <div class={styles.sandboxActions}>
            <button
              type="button"
              class={styles.btnPrimary}
              onclick={() => store.runSandboxProgram(programText)}
            >
              <Play size={13} strokeWidth={2} aria-hidden="true" />
              Run in interpreter
            </button>
            <button
              type="button"
              class={styles.btn}
              disabled={store.busyAction !== null}
              onclick={() => void store.playSandboxOnDevice(programText)}
            >
              <Cpu size={13} strokeWidth={1.85} aria-hidden="true" />
              Play on device (10 s)
            </button>
            <button
              type="button"
              class={styles.btnGhost}
              onclick={() => {
                if (store.rendering?.steady) {
                  draftProgram = store.rendering.steady;
                }
              }}
            >
              Load steady program
            </button>
          </div>
        </Tabs.Content>
      </Tabs.Root>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
