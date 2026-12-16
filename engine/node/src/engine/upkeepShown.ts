import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeJson, type Bag } from "./core.ts";

/**
 * What a cleanup preview showed, kept for a while on the host that showed it. A confirmation carries only a resource's
 * fingerprint, so apply reads the shown observation back by that fingerprint to tell a change the person already
 * agreed to (a block in the preview that closed on its own) from one they did not (a new block, a file still being
 * written). A record that is missing, expired or no longer hashes to the fingerprint is ignored: apply then needs the
 * exact observation again.
 */
const KEEP_MS = 60 * 60_000;
const shownDir = (cfg: Bag) => join(dirname(cfg.state), "previews");
const hex = /^[a-f0-9]{64}$/;

export function rememberShown(cfg: Bag, fingerprint: string, shown: unknown): void {
  if (!hex.test(fingerprint)) return;
  const dir = shownDir(cfg);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeJson(join(dir, fingerprint + ".json"), shown);
  const old = Date.now() - KEEP_MS;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    try {
      if (statSync(path).mtimeMs < old) rmSync(path, { force: true });
    } catch { /* another preview removed it */ }
  }
}

/** The observation shown under `fingerprint`, when `matches` confirms it is the one that fingerprint names. */
export function recallShown<T>(cfg: Bag, fingerprint: string | undefined, matches: (shown: T) => boolean): T | null {
  if (!fingerprint || !hex.test(fingerprint)) return null;
  const path = join(shownDir(cfg), fingerprint + ".json");
  try {
    if (statSync(path).mtimeMs < Date.now() - KEEP_MS) return null;
    const shown = JSON.parse(readFileSync(path, "utf8")) as T;
    return matches(shown) ? shown : null;
  } catch {
    return null;
  }
}
