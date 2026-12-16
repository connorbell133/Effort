// Stale or mistyped links: say what is not there instead of loading forever (EFT-262, EFT-263).
import type { EffortSummary } from "../shared/effort";
import { validHostName } from "../shared/hostIds.ts";

type Listed = Pick<EffortSummary, "name" | "session" | "host">;

/**
 * True once a link's effort is known not to be on its host: its board failed and the portfolio, loaded, has no
 * effort or Rex session by that name there. While either is still loading it is not known yet (false).
 */
export function effortMissing(host: string, effort: string, boardError: string | null | undefined, portfolio: readonly Listed[] | null | undefined): boolean {
  if (!boardError || !portfolio) return false;
  return !portfolio.some((e) => e.host === host && (e.name === effort || e.session === effort));
}

/**
 * The host an effort or block id names, read as the gateway reads it (hostIds.ts `hostOf`): the connection after its
 * last "@" when one by that name is configured ("main@studio", "block:ab12@studio"), else this machine. A plain Rex
 * session may be named "release@qa" with no connection "qa": it is This Mac's. The id, not a link's host segment,
 * decides whose effort a page reads and acts on, since the gateway routes every call by it. null: the id carries a
 * suffix that could name a connection and the connections are not known yet.
 */
export function idHost(id: string, hosts: readonly string[] | null): string | null {
  const at = id.lastIndexOf("@");
  const suffix = at < 1 ? "" : id.slice(at + 1);
  if (!validHostName(suffix)) return "local";
  if (!hosts) return null;
  return hosts.includes(suffix) ? suffix : "local";
}

/**
 * Whether a /$host/$effort(/$block) link can be opened as it is (EFT-317). "ok": the host segment and every id name
 * the same host. "host": the segment can name no host ("LOCAL", "Other Host"). "mismatch": the ids belong to another
 * host than the segment says (/otherhost/Effort App is This Mac's effort), so opening it would show, and act on,
 * the wrong host's effort. "pending": not known until the connections are (`hosts` null). Only "ok" may render the page.
 */
export function linkHost(host: string, ids: readonly (string | null | undefined)[], hosts: readonly string[] | null): "ok" | "host" | "mismatch" | "pending" {
  if (host !== "local" && !validHostName(host)) return "host";
  const named = ids.filter((id): id is string => id != null).map((id) => idHost(id, hosts));
  if (named.some((h) => h !== null && h !== host)) return "mismatch";
  return named.includes(null) ? "pending" : "ok";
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
