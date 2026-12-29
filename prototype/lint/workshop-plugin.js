import { definePlugin, defineRule } from "vite-plus/lint/plugins";

const BANNED_ROOT_PACKAGES = new Set([
  "solid-js",
  "zod",
  "jest",
  "tailwindcss",
  "sass",
  "node-sass",
  "less",
]);

const BANNED_SCOPES = ["@solidjs/", "@kobalte/"];

const HARDCODED_PATH_PATTERNS = [
  { re: /\/Users\/[A-Za-z0-9._-]+\//, label: "machine-local /Users/ path" },
  { re: /\.gemini\/antigravity\/brain/, label: "agent brain directory path" },
  { re: /\.\.\/leds-/, label: "sibling worktree path" },
  { re: /\.claude\/worktrees\//, label: "nested worktree path" },
];

function extractStaticSpecifier(node) {
  if (!node) return null;
  if (typeof node.value === "string") return node.value;
  if (
    node.type === "TemplateLiteral" &&
    (node.expressions?.length ?? 0) === 0 &&
    node.quasis?.length === 1
  ) {
    return node.quasis[0]?.value?.cooked ?? node.quasis[0]?.value?.raw ?? null;
  }
  return null;
}

function isBannedPackage(specifier) {
  for (const scope of BANNED_SCOPES) {
    if (specifier.startsWith(scope)) return true;
  }
  const root = specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier.split("/")[0];
  return BANNED_ROOT_PACKAGES.has(root);
}

const noBannedStackImports = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban legacy SolidJS/Kobalte, Zod, Jest, Tailwind CSS, and CSS preprocessor imports in favor of Svelte 5, bits-ui, Valibot, Vitest, and native CSS Modules.",
    },
    messages: {
      banned:
        'Banned stack import "{{source}}". Use Svelte 5, bits-ui, Valibot, Vitest, and native CSS Modules.',
    },
  },
  create(context) {
    const checkSource = (node) => {
      const source = extractStaticSpecifier(node);
      if (source !== null && isBannedPackage(source)) {
        context.report({ node, messageId: "banned", data: { source } });
      }
    };

    return {
      ImportDeclaration(node) {
        checkSource(node.source);
      },
      ExportNamedDeclaration(node) {
        checkSource(node.source);
      },
      ExportAllDeclaration(node) {
        checkSource(node.source);
      },
      ImportExpression(node) {
        checkSource(node.source);
      },
      CallExpression(node) {
        if (
          node.callee?.type === "Identifier" &&
          node.callee.name === "require" &&
          (node.arguments?.length ?? 0) > 0
        ) {
          checkSource(node.arguments[0]);
        }
      },
    };
  },
});

const noHardcodedPaths = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow hardcoded machine-local user paths, agent brain directories, or worktree paths.",
    },
    messages: {
      hardcodedPath:
        "Do not hardcode {{label}} in source code; resolve paths relative to the workspace or environment.",
    },
  },
  create(context) {
    const checkValue = (node, text) => {
      if (typeof text !== "string" || text.length === 0) return;
      for (const { re, label } of HARDCODED_PATH_PATTERNS) {
        if (re.test(text)) {
          context.report({ node, messageId: "hardcodedPath", data: { label } });
          return;
        }
      }
    };

    return {
      Literal(node) {
        if (typeof node.value === "string") {
          checkValue(node, node.value);
        }
      },
      TemplateElement(node) {
        checkValue(node, node.value?.raw ?? "");
      },
    };
  },
});

const noThrowInPure = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow throw statements in pure domain modules; return typed Result values instead.",
    },
    messages: {
      noThrow: "Pure domain modules must not throw; return a typed Result value instead.",
    },
  },
  create(context) {
    return {
      ThrowStatement(node) {
        context.report({ node, messageId: "noThrow" });
      },
    };
  },
});

export default definePlugin({
  meta: { name: "workshop" },
  rules: {
    "no-banned-stack-imports": noBannedStackImports,
    "no-hardcoded-paths": noHardcodedPaths,
    "no-throw-in-pure": noThrowInPure,
  },
});
