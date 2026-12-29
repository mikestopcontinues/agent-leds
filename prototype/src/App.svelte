<script lang="ts">
  import { Tooltip } from "bits-ui";
  import AlertTriangle from "@lucide/svelte/icons/alert-triangle";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import { Toaster } from "svelte-sonner";
  import AnimationPanel from "./components/AnimationPanel.svelte";
  import ColorPanel from "./components/ColorPanel.svelte";
  import HardwarePanel from "./components/HardwarePanel.svelte";
  import PreviewLookPanel from "./components/PreviewLookPanel.svelte";
  import QueuePanel from "./components/QueuePanel.svelte";
  import StripStage from "./components/StripStage.svelte";
  import WorkbenchDialog from "./components/WorkbenchDialog.svelte";
  import { WorkshopStore } from "./state/workshopStore.svelte";
  import styles from "./App.module.css";

  const store = new WorkshopStore();

  let dialogOpen = $state(false);
  let dialogTab = $state<"shortcuts" | "sandbox">("shortcuts");

  function openDialog(tab: "shortcuts" | "sandbox"): void {
    dialogTab = tab;
    dialogOpen = true;
  }

  function handleKeydown(event: KeyboardEvent): void {
    const target = event.target;
    const isEditing =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable);

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (store.isUnsaved) {
        void store.save();
      }
      return;
    }

    if (isEditing || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }

    switch (event.key) {
      case "1":
        store.addItem("error");
        break;
      case "2":
        store.addItem("question");
        break;
      case "3":
        store.addItem("stopped");
        break;
      case "4":
        store.addItem("working");
        break;
      case "r":
      case "R":
        store.replay();
        break;
      case "d":
      case "D":
        void store.showOnDevice();
        break;
      case "t":
      case "T":
        store.toggleTrueColor();
        break;
      case "?":
        openDialog("shortcuts");
        break;
      default:
        break;
    }
  }

  $effect(() => {
    return () => {
      store.destroy();
    };
  });

  $effect(() => {
    window.addEventListener("keydown", handleKeydown);
    return () => {
      window.removeEventListener("keydown", handleKeydown);
    };
  });
</script>

<Tooltip.Provider delayDuration={250}>
  <Toaster theme="dark" position="bottom-right" richColors closeButton />

  <div class={styles.shell}>
    <header class={styles.header}>
      <div class={styles.titleBlock}>
        <h1>agent-leds workshop</h1>
        <p class={styles.subtitle}>
          SidePulse Pro optical tuning console — every frame runs through the firmware’s
          <code>sdled.wasm</code> interpreter.
        </p>
      </div>
    </header>

    <main class={styles.main}>
      {#if store.loadError}
        <section class={styles.stateCard} role="alert">
          <AlertTriangle size={20} strokeWidth={1.85} class={styles.errorIcon} aria-hidden="true" />
          <div class={styles.stateBody}>
            <h2>Workshop failed to initialize</h2>
            <p>{store.loadError}</p>
            <button type="button" class={styles.retryBtn} onclick={() => void store.reload()}>
              <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
              Retry connection
            </button>
          </div>
        </section>
      {:else if !store.ready}
        <section class={styles.stateCard} role="status" aria-live="polite">
          <div class={styles.stateBody}>
            <h2>Loading firmware interpreter…</h2>
            <p>Connecting to <code>agent-leds</code> and initializing <code>sdled.wasm</code>.</p>
          </div>
        </section>
      {:else}
        <StripStage {store} onOpenDialog={openDialog} />

        <div class={styles.grid}>
          <div class={styles.column}>
            <QueuePanel {store} />
            <ColorPanel {store} />
            <PreviewLookPanel {store} />
          </div>

          <div class={styles.column}>
            <AnimationPanel {store} />
            <HardwarePanel {store} />
          </div>
        </div>

        <WorkbenchDialog
          {store}
          open={dialogOpen}
          tab={dialogTab}
          onOpenChange={(open) => {
            dialogOpen = open;
          }}
          onTabChange={(tab) => {
            dialogTab = tab;
          }}
        />
      {/if}
    </main>
  </div>
</Tooltip.Provider>
