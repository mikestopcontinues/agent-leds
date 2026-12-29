import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CACHEDIR_TAG_CONTENT =
  "Signature: 8a477f597d28d172789f06886806bc55\n" +
  "# Managed by agent-leds so backup tools (--exclude-caches) skip build and dependency caches.\n";

const prototypeDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(prototypeDir, "..");

for (const dirPath of [join(prototypeDir, "node_modules"), join(repoRoot, "target")]) {
  if (existsSync(dirPath)) {
    writeFileSync(join(dirPath, "CACHEDIR.TAG"), CACHEDIR_TAG_CONTENT, "utf8");
  }
}
