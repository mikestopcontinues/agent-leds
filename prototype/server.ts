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

import { isRecord } from "./src/service";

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

function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error("Expected a JSON object");
  }
  return value;
}

/** Creates the workshop API app; mounted by Vite in dev/preview and by Node in `pnpm start`. */
export function createWorkshopApp(runLeds: LedsRunner = spawnLeds): Hono {
  const app = new Hono();

  app.onError((error, c) => c.json({ error: error.message }, 400));

  app.get("/api/palettes", async (c) => {
    const raw = await runLeds(["palette", "--json"]);
    return c.json(JSON.parse(raw) as unknown);
  });

  // Renders a scene as the service would.
  app.post("/api/render", async (c) => {
    const scene: unknown = await c.req.json();
    const raw = await runLeds(["render"], JSON.stringify(scene));
    return c.json(JSON.parse(raw) as unknown);
  });

  // Shows a scene on the device for a while.
  app.post("/api/show", async (c) => {
    const body = asRecord(await c.req.json());
    const seconds = Number(body.seconds);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return c.json({ error: "seconds must be a positive number" }, 400);
    }
    await runLeds(["show", "--seconds", String(seconds)], JSON.stringify(body.scene));
    return c.json(null);
  });

  // Shows a raw program on the device for a while.
  app.post("/api/play", async (c) => {
    const body = asRecord(await c.req.json());
    const seconds = Number(body.seconds);
    if (typeof body.program !== "string") {
      return c.json({ error: "program must be a string" }, 400);
    }
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return c.json({ error: "seconds must be a positive number" }, 400);
    }
    await runLeds(["play", "-", "--seconds", String(seconds)], body.program);
    return c.json(null);
  });

  // Saves every setting to the service and returns what it saved.
  app.post("/api/config", async (c) => {
    const config: unknown = await c.req.json();
    const raw = await runLeds(["configure"], JSON.stringify(config));
    return c.json(JSON.parse(raw) as unknown);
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
