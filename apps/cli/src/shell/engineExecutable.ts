import { lstatSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function engineExecutable() {
  if (lstatSync(new URL("../../cli-artifact.json", import.meta.url), { throwIfNoEntry: false })) return "rex-effort-engine";
  const repositoryEngine = fileURLToPath(new URL("../../../../bin/rex-effort-engine", import.meta.url));
  return lstatSync(repositoryEngine, { throwIfNoEntry: false }) ? repositoryEngine : "rex-effort-engine";
}
