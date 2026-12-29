import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig, type Plugin } from "vite-plus";
import { createWorkshopApp } from "./server";

const WASM_PATH = join(import.meta.dirname, "vendor", "sdled.wasm");
const PORT = Number(process.env.PORT) || 4477;

async function serveWasm(res: ServerResponse): Promise<void> {
  try {
    const bytes = await readFile(WASM_PATH);
    if (res.destroyed || res.writableEnded) return;
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/wasm");
    res.end(bytes);
  } catch {
    if (res.destroyed || res.writableEnded) return;
    res.statusCode = 404;
    res.end("sdled.wasm not found");
  }
}

function workshopServerPlugin(): Plugin {
  const apiListener = getRequestListener(createWorkshopApp().fetch);
  const attachMiddleware = (server: {
    middlewares: {
      use: (handler: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void;
    };
  }) => {
    server.middlewares.use((req, res, next) => {
      const url = req.url ?? "";
      if (url === "/sdled.wasm") {
        void serveWasm(res);
        return;
      }
      if (url.startsWith("/api/")) {
        void apiListener(req, res);
        return;
      }
      next();
    });
  };

  return {
    name: "agent-leds-workshop-server",
    configureServer: attachMiddleware,
    configurePreviewServer: attachMiddleware,
    async generateBundle() {
      const source = await readFile(WASM_PATH);
      this.emitFile({ type: "asset", fileName: "sdled.wasm", source });
    },
  };
}

export default defineConfig({
  plugins: [svelte(), ...(process.env.VITEST ? [] : [workshopServerPlugin()])],
  server: {
    host: "127.0.0.1",
    port: PORT,
    strictPort: false,
  },
  preview: {
    host: "127.0.0.1",
    port: PORT,
    strictPort: false,
  },
  css: {
    modules: {
      generateScopedName: "[name]_[local]_[hash:base64:5]",
    },
  },
  build: {
    target: "es2024",
  },
  staged: {
    "*.{ts,svelte,js,mjs,css,json}": "vp check --fix --deny-warnings",
  },
  fmt: {
    singleQuote: false,
    semi: true,
    trailingComma: "all",
    printWidth: 100,
    ignorePatterns: [
      "dist/**",
      "node_modules/**",
      "pnpm-lock.yaml",
      "vendor/**",
      "test-results/**",
      "playwright-report/**",
    ],
  },
  lint: {
    plugins: ["typescript", "unicorn", "import", "oxc", "promise", "vitest"],
    jsPlugins: ["./lint/workshop-plugin.js", "./lint/svelte5-plugin.js"],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    categories: {
      correctness: "error",
      suspicious: "error",
      perf: "error",
    },
    rules: {
      "no-console": "off",
      eqeqeq: "error",
      "no-var": "error",
      "prefer-const": "error",
      "import/no-cycle": "error",
      "import/no-unassigned-import": ["error", { allow: ["**/*.css"] }],
      "typescript/no-explicit-any": "error",
      "typescript/consistent-type-imports": "error",
      "typescript/no-floating-promises": "error",
      "typescript/no-misused-promises": "error",
      "typescript/await-thenable": "error",
      "typescript/only-throw-error": "error",
      "typescript/prefer-promise-reject-errors": "error",
      "typescript/switch-exhaustiveness-check": "error",
      "typescript/no-deprecated": "error",
      "typescript/no-unnecessary-type-assertion": "error",
      "unicorn/prefer-node-protocol": "error",
      "workshop/no-banned-stack-imports": "error",
      "workshop/no-hardcoded-paths": "error",
      "svelte5/no-svelte4-legacy": "error",
      "svelte5/no-pushstate-in-effect": "error",
    },
    overrides: [
      {
        files: ["src/color.ts", "src/service.ts", "src/result.ts"],
        rules: {
          "workshop/no-throw-in-pure": "error",
        },
      },
      {
        files: ["**/*.d.ts"],
        rules: {
          "typescript/consistent-type-imports": [
            "error",
            { prefer: "type-imports", disallowTypeAnnotations: false },
          ],
        },
      },
      {
        files: ["**/*.test.ts", "e2e/**/*.ts"],
        rules: {
          "typescript/no-non-null-assertion": "off",
          "vitest/no-conditional-expect": "off",
        },
      },
    ],
    ignorePatterns: [
      "dist/**",
      "node_modules/**",
      "vendor/**",
      "test-results/**",
      "playwright-report/**",
    ],
  },
  test: {
    include: ["src/**/*.test.ts", "lint/**/*.test.ts"],
    environment: "node",
    globals: false,
    testTimeout: 30_000,
  },
});
