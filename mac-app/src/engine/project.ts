import { basename, isAbsolute, normalize } from "node:path";
import { statSync, realpathSync } from "node:fs";
import { repoOf } from "./gitinfo.ts";
import type { Bag } from "./core.ts";

/** Unknown ownership stays unknown; a GitHub name alone cannot identify a checkout. */
export function projectOf(cfg: Bag, blocks: Bag[] = []) {
  const host = cfg.project?.host ?? "local";
  const path = cfg.project?.root || cfg.checkout || blocks.find((b) => b.role === "orchestrator")?.cwd;
  if (typeof host !== "string" || !host || typeof path !== "string" || !isAbsolute(path)) return null;
  let root = normalize(path);
  if (host === "local" && statSync(root, { throwIfNoEntry: false })?.isDirectory())
    root = repoOf(root)[0] || realpathSync(root);
  return { key: JSON.stringify([host, root]), name: basename(root) || root, host, root };
}
