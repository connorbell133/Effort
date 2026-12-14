import { delimiter, join, resolve } from "node:path";
import { root } from "./core.ts";
import { executable } from "./supervisor.ts";

/** Resolve the launcher outside the installed engine before looking on PATH. */
export function resolveBoardCli(engineRoot = root, path = process.env.PATH ?? "") {
  const resources = resolve(engineRoot, "../..");
  const desktopBundle = engineRoot === join(resources, "engine", "node");
  const bundled = desktopBundle
    ? [join(resources, "bin/rex-effort"), join(resources, "cli/bin/rex-effort")]
    : [join(engineRoot, "bin/rex-effort")];
  const onPath = path.split(delimiter).filter(Boolean).map(directory => resolve(directory, "rex-effort"));
  return [...bundled, ...onPath].find(candidate => executable(candidate));
}
