import { lstatSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function bundledEngine() {
  const installed = lstatSync(new URL("../../cli-artifact.json", import.meta.url), { throwIfNoEntry: false });
  const entries = installed ? ["../../../engine/node/bin/rex-effort-engine"]
    : ["../../../../bin/rex-effort-engine", "../../../../engine/node/bin/rex-effort-engine"];
  for (const entry of entries) {
    const path = new URL(entry, import.meta.url);
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) return fileURLToPath(path);
  }
}

export function engineExecutable() {
  return bundledEngine() ?? "rex-effort-engine";
}
