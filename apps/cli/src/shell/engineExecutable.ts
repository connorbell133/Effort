import { lstatSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function engineExecutable() {
  const repositoryEngine = fileURLToPath(new URL("../../../../bin/rex-effort-engine", import.meta.url));
  return lstatSync(repositoryEngine, { throwIfNoEntry: false }) ? repositoryEngine : "rex-effort-engine";
}
