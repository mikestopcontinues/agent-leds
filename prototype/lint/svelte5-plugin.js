import { definePlugin, defineRule } from "vite-plus/lint/plugins";

const SVELTE4_CORE_APIS = new Set(["createEventDispatcher", "beforeUpdate", "afterUpdate"]);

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

function unwrapExpression(node) {
  let cur = node;
  while (
    cur &&
    (cur.type === "ChainExpression" ||
      cur.type === "ParenthesizedExpression" ||
      cur.type === "TSAsExpression" ||
      cur.type === "TSTypeAssertion" ||
      cur.type === "TSSatisfiesExpression" ||
      cur.type === "TSNonNullExpression")
  ) {
    cur = cur.expression;
  }
  return cur;
}

function getCalleeChain(rawNode) {
  const parts = [];
  let cur = unwrapExpression(rawNode);
  while (cur?.type === "MemberExpression") {
    if (cur.computed || cur.property?.type !== "Identifier") return null;
    parts.push(cur.property.name);
    cur = unwrapExpression(cur.object);
  }
  if (cur?.type !== "Identifier") return null;
  parts.push(cur.name);
  parts.reverse();
  if (parts[0] === "globalThis" && parts.length > 1) {
    parts.shift();
  }
  return parts;
}

function isSvelteEffectCall(node) {
  const chain = getCalleeChain(node.callee);
  if (!chain) return false;
  if (chain.length === 1 && chain[0] === "$effect") return true;
  if (chain.length === 2 && chain[0] === "$effect" && chain[1] === "pre") return true;
  return false;
}

function isHistoryPushStateCall(node) {
  const chain = getCalleeChain(node.callee);
  if (!chain) return false;
  if (chain.length === 2 && chain[0] === "history" && chain[1] === "pushState") return true;
  if (
    chain.length === 3 &&
    chain[0] === "window" &&
    chain[1] === "history" &&
    chain[2] === "pushState"
  ) {
    return true;
  }
  return false;
}

const noSvelte4Legacy = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce Svelte 5 Runes by banning svelte/store, createEventDispatcher, beforeUpdate/afterUpdate, export let props, and $: reactive labels.",
    },
    messages: {
      svelteStore:
        'Legacy "svelte/store" is disallowed in Svelte 5; use Runes ($state, $derived, *.svelte.ts) instead.',
      legacyApi:
        'Legacy Svelte 4 API "{{name}}" is disallowed; use callback props or $effect/$effect.pre instead.',
      exportLet:
        'Legacy Svelte 4 "export let" prop is disallowed; use `let { ... } = $props()` instead.',
      reactiveLabel:
        'Legacy Svelte 4 "$:" reactive label is disallowed; use `$derived(...)` or `$effect(...)` instead.',
    },
  },
  create(context) {
    const filename = (context.filename ?? "").replaceAll("\\", "/");
    const isSvelteComponent = filename.endsWith(".svelte");

    const checkStoreSpecifier = (node) => {
      const source = extractStaticSpecifier(node);
      if (source === "svelte/store") {
        context.report({ node, messageId: "svelteStore" });
      }
    };

    return {
      ImportDeclaration(node) {
        const source = extractStaticSpecifier(node.source);
        if (source === "svelte/store") {
          context.report({ node: node.source, messageId: "svelteStore" });
          return;
        }
        if (source === "svelte") {
          for (const spec of node.specifiers ?? []) {
            if (
              spec.type === "ImportSpecifier" &&
              spec.imported?.type === "Identifier" &&
              SVELTE4_CORE_APIS.has(spec.imported.name)
            ) {
              context.report({
                node: spec,
                messageId: "legacyApi",
                data: { name: spec.imported.name },
              });
            }
          }
        }
      },
      ExportNamedDeclaration(node) {
        checkStoreSpecifier(node.source);
        if (
          isSvelteComponent &&
          node.declaration?.type === "VariableDeclaration" &&
          node.declaration.kind === "let"
        ) {
          context.report({ node, messageId: "exportLet" });
        }
      },
      ExportAllDeclaration(node) {
        checkStoreSpecifier(node.source);
      },
      ImportExpression(node) {
        checkStoreSpecifier(node.source);
      },
      LabeledStatement(node) {
        if (node.label?.type === "Identifier" && node.label.name === "$") {
          context.report({ node, messageId: "reactiveLabel" });
        }
      },
    };
  },
});

const noPushStateInEffect = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow calling history.pushState inside $effect or $effect.pre, which overwrites browser history on popstate.",
    },
    messages: {
      pushStateInEffect:
        "Do not call history.pushState() inside $effect/$effect.pre; push history only in user-triggered actions and sync popstate separately.",
    },
  },
  create(context) {
    let effectDepth = 0;

    return {
      CallExpression(node) {
        if (isSvelteEffectCall(node)) {
          effectDepth += 1;
          return;
        }
        if (effectDepth > 0 && isHistoryPushStateCall(node)) {
          context.report({ node, messageId: "pushStateInEffect" });
        }
      },
      "CallExpression:exit"(node) {
        if (isSvelteEffectCall(node)) {
          effectDepth -= 1;
        }
      },
    };
  },
});

export default definePlugin({
  meta: { name: "svelte5" },
  rules: {
    "no-svelte4-legacy": noSvelte4Legacy,
    "no-pushstate-in-effect": noPushStateInEffect,
  },
});
