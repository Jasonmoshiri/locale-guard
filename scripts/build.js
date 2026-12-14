// Turn src/**/*.ts into dist/**/*.js with Node's own type stripper, so the package runs from
// node_modules (Node won't strip types there) with no compiler and no dependencies.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

process.removeAllListeners("warning"); // stripTypeScriptTypes is marked experimental; the notice is noise here
const src = fileURLToPath(new URL("../src/", import.meta.url));
const out = fileURLToPath(new URL("../dist/", import.meta.url));
rmSync(out, { recursive: true, force: true });
for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
  const from = join(entry.parentPath ?? entry.path, entry.name);
  const to = join(out, relative(src, from)).replace(/\.ts$/, ".js");
  mkdirSync(dirname(to), { recursive: true });
  const code = stripTypeScriptTypes(readFileSync(from, "utf8"), { mode: "strip" })
    .replace(/(from\s+["']\.{1,2}\/[^"']+)\.ts(["'])/g, "$1.js$2");
  writeFileSync(to, code);
}
