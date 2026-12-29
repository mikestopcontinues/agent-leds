# agent-leds

macOS status-light daemon for coding agents on a SidePulse Pro (8× WS2816 RGB LEDs behind a frosted diffuser in the Mac SD slot), paired with a Svelte 5 optical calibration workshop in `prototype/`.

## Repository Layout

- `src/`, `tests/`, `Cargo.toml` — Rust 2024 `agent-leds` CLI and LaunchAgent daemon (zero-I/O pure cores in `fsm.rs`, `queue.rs`, `render.rs`, `player.rs`; strict Clippy pedantic + deny `unwrap_used`/`expect_used`/`panic`/`wildcard_enum_match_arm`).
- `prototype/` — Svelte 5 (Runes) + Vite+ + TypeScript 7 + Hono workshop console:
  - `server.ts` — Hono `/api/*` bridge to the `agent-leds` CLI, validated with Valibot.
  - `previews.ts` — Regenerates README animated/static WebP strips (`docs/previews/*.webp`).
  - `vendor/sdled.wasm` — SidePulse firmware `LEDS.LED` interpreter compiled to WebAssembly.
  - `src/color.ts`, `src/engine.ts`, `src/service.ts`, `src/result.ts` — Pure, DOM-free WS2816 color model, WASM engine wrapper, and Valibot boundary schemas (zero throws in `color.ts`, `service.ts`, `result.ts`).
  - `src/state/workshopStore.svelte.ts` — Svelte 5 Runes + `runed` (`AnimationFrames`, `IsDocumentVisible`, `PersistedState`, `Debounced`) reactive store.
  - `src/components/` — Modular optical strip stage and `bits-ui` v2 panels/controls styled with native CSS Modules (no Tailwind or CSS preprocessors).
  - `lint/` — Custom Oxlint `jsPlugins` (`workshop-plugin.js`, `svelte5-plugin.js`) and end-to-end rule tests (`rules.test.ts`).
  - `e2e/` — Playwright E2E + `@axe-core/playwright` WCAG accessibility checks.
- `.agents/mcp_config.json` — Local per-repo `@sveltejs/mcp` config (`svelte-autofixer`).
- `.githooks/` — Committed Git hooks (`pre-commit`, `commit-msg`, `pre-push`).

## Key Commands

```sh
# Rust crate
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo build

# Workshop (from prototype/)
pnpm install
pnpm run dev           # Vite+ dev server + Hono /api/* bridge on 127.0.0.1:4477
pnpm run check         # vp check --deny-warnings + svelte-check + lint:size (<=650 LOC) + knip
pnpm run test          # Vitest unit, firmware program, and custom Oxlint plugin tests
pnpm run test:e2e      # Playwright + axe-core WCAG E2E checks
pnpm run build         # Production bundle + CACHEDIR.TAG refresh
pnpm run previews      # Regenerate docs/previews/*.webp (requires agent-leds on PATH + img2webp/cwebp)
```

## Hooks & Cache Hygiene

- Enable committed hooks once per clone: `git config core.hooksPath .githooks`.
- `pre-commit`: runs `vp staged` on `prototype/`, conditional `svelte-check --fail-on-warnings`, `lint:size`, `gitleaks`, `rustfmt --check`, `cargo machete`, and `actionlint`.
- `commit-msg`: blocks AI `Co-Authored-By:` trailers.
- `pre-push`: runs full `pnpm --dir prototype run check`, `pnpm --dir prototype run test`, `actionlint` (when workflows change), and full Rust fmt/clippy/test/machete gates (when Rust files change).
- `prototype/scripts/write-cachedir-tag.mjs` runs on `postinstall` and `build` to maintain `CACHEDIR.TAG` in `prototype/node_modules/` and `target/`.
