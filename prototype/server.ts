// Bridges the workshop page to the installed `agent-leds` CLI, so the page
// shows exactly what the service renders, can preview on the device and can
// save its settings to the service.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

import {
  parseConfig,
  parseNamedPalettes,
  parsePlayRequest,
  parseRendering,
  parseScene,
  parseShowRequest,
} from "./src/service";

export type LedsRunner = (args: string[], stdin?: string) => Promise<string>;

export function spawnLeds(args: string[], stdin = ""): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("agent-leds", args, { stdio: ["pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    // Subcommands like `palette --json` exit without reading stdin, which can raise EPIPE.
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        const message = Buffer.concat(stderr)
          .toString("utf8")
          .replace(/^Error: /, "")
          .trim();
        reject(new Error(message || `agent-leds exited with ${String(code)}`));
        return;
      }
      resolvePromise(Buffer.concat(stdout).toString("utf8"));
    });

    child.stdin.end(stdin);
  });
}

function parseJson(raw: string): unknown {
  return JSON.parse(raw) as unknown;
}

/** Creates the workshop API app; mounted by Vite in dev/preview and by Node in `pnpm start`. */
export function createWorkshopApp(runLeds: LedsRunner = spawnLeds): Hono {
  const app = new Hono();

  app.onError((error, c) => c.json({ error: error.message }, 400));

  app.get("/api/palettes", async (c) => {
    const raw = await runLeds(["palette", "--json"]);
    const parsed = parseNamedPalettes(parseJson(raw));
    if (!parsed.ok) return c.json({ error: parsed.error }, 502);
    return c.json(parsed.value);
  });

  // Renders a scene as the service would.
  app.post("/api/render", async (c) => {
    const parsedScene = parseScene(await c.req.json());
    if (!parsedScene.ok) return c.json({ error: parsedScene.error }, 400);
    const raw = await runLeds(["render"], JSON.stringify(parsedScene.value));
    const parsed = parseRendering(parseJson(raw));
    if (!parsed.ok) return c.json({ error: parsed.error }, 502);
    return c.json(parsed.value);
  });

  // Shows a scene on the device for a while.
  app.post("/api/show", async (c) => {
    const parsed = parseShowRequest(await c.req.json());
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    await runLeds(
      ["show", "--seconds", String(parsed.value.seconds)],
      JSON.stringify(parsed.value.scene),
    );
    return c.json(null);
  });

  // Shows a raw program on the device for a while.
  app.post("/api/play", async (c) => {
    const parsed = parsePlayRequest(await c.req.json());
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    await runLeds(["play", "-", "--seconds", String(parsed.value.seconds)], parsed.value.program);
    return c.json(null);
  });

  // Saves every setting to the service and returns what it saved.
  app.post("/api/config", async (c) => {
    const parsedConfig = parseConfig(await c.req.json());
    if (!parsedConfig.ok) return c.json({ error: parsedConfig.error }, 400);
    const raw = await runLeds(["configure"], JSON.stringify(parsedConfig.value));
    const parsed = parseConfig(parseJson(raw));
    if (!parsed.ok) return c.json({ error: parsed.error }, 502);
    return c.json(parsed.value);
  });

  return app;
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const dir = import.meta.dirname;
  const port = Number(process.env.PORT) || 4477;
  const app = createWorkshopApp();

  app.get("/sdled.wasm", async (c) => {
    const bytes = await readFile(join(dir, "vendor", "sdled.wasm"));
    return c.body(bytes, 200, { "Content-Type": "application/wasm" });
  });
  app.use("/*", serveStatic({ root: "./dist" }));

  serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, (info) => {
    console.log(`agent-leds workshop: http://127.0.0.1:${String(info.port)}`);
  });
}
