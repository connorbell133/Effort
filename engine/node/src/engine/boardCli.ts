import { existsSync, realpathSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { root } from "./core.ts";
import { executable } from "./supervisor.ts";

/** Both opening a Board and running its helper commands use the same installed CLI search. */
export function resolveBoardCli(bundled = join(root, "bin/rex-effort"), path = process.env.PATH ?? "") {
  const sibling = resolve(dirname(bundled), "../../../cli/bin/rex-effort");
  const onPath = path.split(delimiter).filter(Boolean).map(dir => resolve(dir, "rex-effort"));
  for (const candidate of [bundled, sibling, ...onPath]) {
    if (!executable(candidate)) continue;
    try {
      const actual = realpathSync(candidate);
      const packageRoot = dirname(dirname(actual));
      const independent = existsSync(join(packageRoot, "cli-artifact.json"))
        || existsSync(join(packageRoot, "apps/cli/src/main.ts"))
        || actual === sibling
        || (candidate !== bundled && actual !== resolve(bundled) && !existsSync(join(packageRoot, "engine-artifact.json")));
      return { path: candidate, independent, onPath: candidate !== bundled && candidate !== sibling };
    } catch {
      // An installation may be swapping its resource directories while the Board opens.
    }
  }
}
