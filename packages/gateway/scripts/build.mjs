import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const source = fileURLToPath(new URL("../src/", import.meta.url));
const output = fileURLToPath(new URL("../dist/", import.meta.url));
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const version = process.env.EFFORT_GATEWAY_HOST_RELEASE ?? manifest.effortHostRelease;
if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i.test(version)) {
  throw Error("Invalid Effort host release. Set EFFORT_GATEWAY_HOST_RELEASE to a version such as 0.1.3.");
}

rmSync(output, { recursive: true, force: true });
mkdirSync(output);
function buildModule(directory, name) {
  const code = stripTypeScriptTypes(readFileSync(join(directory, name), "utf8"))
    .replace(/((?:from\s+|import\s*\(\s*)["']\.\/)(?:src\/)?([\w-]+)\.ts(["'])/g, "$1$2.js$3");
  if (/(?:engine\/node|apps\/desktop|from\s+["']electron["'])/.test(code))
    throw new Error(name + " retained a dependency on application or engine source");
  writeFileSync(join(output, name.replace(/\.ts$/, ".js")), code);
}

for (const name of readdirSync(source)) {
  if (name.endsWith(".ts")) buildModule(source, name);
}
for (const entry of ["index.ts", "node.ts"]) buildModule(fileURLToPath(new URL("../", import.meta.url)), entry);

writeFileSync(join(output, "host-release.json"), JSON.stringify({ version }) + "\n");
