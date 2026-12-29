import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_LINES = 650;
const CHECKED_EXTENSIONS = new Set([".ts", ".svelte", ".css", ".js", ".mjs"]);
const IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  "vendor",
  "test-results",
  "playwright-report",
]);

const prototypeDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (IGNORED_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const info = statSync(full);
    if (info.isDirectory()) {
      walk(full, files);
    } else {
      const dot = entry.lastIndexOf(".");
      if (dot >= 0 && CHECKED_EXTENSIONS.has(entry.slice(dot))) {
        files.push(full);
      }
    }
  }
  return files;
}

const files = [
  ...walk(join(prototypeDir, "src")),
  ...walk(join(prototypeDir, "lint")),
  ...walk(join(prototypeDir, "scripts")),
];

const violations = [];
for (const file of files) {
  const lines = readFileSync(file, "utf8").split("\n").length;
  if (lines > MAX_LINES) {
    violations.push(
      `${relative(prototypeDir, file)}: ${String(lines)} lines (max ${String(MAX_LINES)})`,
    );
  }
}

if (violations.length > 0) {
  console.error(`File-size ceiling check failed (${String(violations.length)} violation(s)):`);
  for (const violation of violations) {
    console.error(`  - ${violation}`);
  }
  process.exit(1);
}

console.log(
  `File-size ceiling OK: ${String(files.length)} files checked (<= ${String(MAX_LINES)} lines).`,
);
