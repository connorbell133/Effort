import { readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const top = fileURLToPath(new URL("../src/", import.meta.url));
const manifest = fileURLToPath(new URL("../package.json", import.meta.url));
const defaults = fileURLToPath(new URL("../starter/", import.meta.url));
const violations = [];
for (const entry of readdirSync(top, { recursive: true })) {
  if (!entry.endsWith(".ts")) continue;
  const file = resolve(top, entry);
  const source = readFileSync(file, "utf8");
  const imports = source.matchAll(/(?:\bfrom\s+|\bimport\s*(?:\(\s*)?)(["'])([^"'\n]+)\1/g);
  for (const [, , specifier] of imports) {
    const destination = resolve(dirname(file), specifier);
    const relative = specifier.startsWith(".");
    if (specifier === "electron" || specifier.startsWith("electron/") ||
        specifier.includes("mac-app/") || specifier.includes("apps/") ||
        isAbsolute(specifier) || relative && destination !== manifest && !destination.startsWith(top) && !destination.startsWith(defaults)) {
      violations.push(entry + " imports outside the standalone engine: " + specifier);
    }
  }
}
if (violations.length) throw Error(violations.join("\n"));
console.log("Engine source boundary passed");
