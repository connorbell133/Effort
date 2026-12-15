// Stale or mistyped links: say what is not there instead of loading forever (EFT-262, EFT-263).
import type { EffortSummary } from "../shared/effort";

type Listed = Pick<EffortSummary, "name" | "session" | "host">;

/**
 * True once a link's effort is known not to be on its host: its board failed and the portfolio, loaded, has no
 * effort or Rex session by that name there. While either is still loading it is not known yet (false).
 */
export function effortMissing(host: string, effort: string, boardError: string | null | undefined, portfolio: readonly Listed[] | null | undefined): boolean {
  if (!boardError || !portfolio) return false;
  return !portfolio.some((e) => e.host === host && (e.name === effort || e.session === effort));
}

/** A project link's key: the JSON pair [host, checkout root] the engine gives (model.ts). null when it is not one. */
export function parseProjectKey(key: string): { host: string; root: string } | null {
  let value: unknown;
  try {
    value = JSON.parse(key);
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [host, root] = value;
  if (typeof host !== "string" || !host || typeof root !== "string" || !root) return null;
  return { host, root };
}
