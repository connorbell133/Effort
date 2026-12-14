import { lstatSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function bundledEngine() {
  const installed = lstatSync(new URL("../../cli-artifact.json", import.meta.url), { throwIfNoEntry: false });
  const path = new URL(installed ? "../../../engine/node/bin/rex-effort-engine" : "../../../../bin/rex-effort-engine", import.meta.url);
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() ? fileURLToPath(path) : undefined;
}

export function engineExecutable() {
  return bundledEngine() ?? "rex-effort-engine";
}
