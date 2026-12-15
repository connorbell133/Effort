import { basename, isAbsolute, normalize } from "node:path";
import { statSync, realpathSync } from "node:fs";
import { jjOnly, repoOf } from "./gitinfo.ts";
import type { Bag } from "./core.ts";

export function projectPath(cfg: Bag, blocks: Bag[] = []) {
  return cfg.project?.root || cfg.checkout || blocks.find((b) => b.role === "orchestrator")?.cwd;
}

/** Unknown ownership stays unknown; a GitHub name alone cannot identify a checkout. */
export function projectOf(cfg: Bag, blocks: Bag[] = []) {
  const host = cfg.project?.host ?? "local";
  const path = projectPath(cfg, blocks);
  if (typeof host !== "string" || !host || typeof path !== "string" || !isAbsolute(path)) return null;
  let root = normalize(path);
  if (host === "local" && statSync(root, { throwIfNoEntry: false })?.isDirectory())
    root = repoOf(root)[0] || realpathSync(root);
  return { key: JSON.stringify([host, root]), name: basename(root) || root, host, root };
}

/** Older dedicated leads may carry the local jj workspace path as their saved project key. */
export function ownsProjectLead(cfg: Bag, key: string): boolean {
  if (cfg.project_lead === key) return true;
  const saved = cfg.project;
  return saved?.host === "local" && cfg.project_lead === JSON.stringify([saved.host, saved.root]) &&
    jjOnly(saved.root) && projectOf(cfg)?.key === key;
}
