import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const source = fileURLToPath(new URL("../src/", import.meta.url));
const output = fileURLToPath(new URL("../dist/", import.meta.url));
rmSync(output, { recursive: true, force: true });
mkdirSync(output);
for (const name of readdirSync(source)) {
  if (!name.endsWith(".ts")) continue;
  const code = stripTypeScriptTypes(readFileSync(join(source, name), "utf8"))
    .replace(/((?:from\s+|import\s*\(\s*)["']\.\/[\w-]+)\.ts(["'])/g, "$1.js$2");
  if (/(?:engine\/node|apps\/desktop|from\s+["']electron["'])/.test(code))
    throw new Error(name + " retained a dependency on application or engine source");
  writeFileSync(join(output, name.replace(/\.ts$/, ".js")), code);
}

const release = JSON.parse(readFileSync(new URL("../../../apps/desktop/package.json", import.meta.url), "utf8"));
writeFileSync(join(output, "host-release.json"), JSON.stringify({ version: release.version }) + "\n");
