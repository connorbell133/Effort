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

export interface NotFoundCopy {
  heading: string;
  title: string;
  description: string;
  action?: { label: string; to: "/settings/archived" };
  back?: { label: string; to: "/settings" };
}

/**
 * What a link to `/$host/$effort[/$block]` whose effort is not on its host says (EFT-322). The route's parts are a
 * host, an effort and a block, so the copy names them as such. A host this app has no connection to never gets here:
 * HostLink shows HostNotFound for it (EFT-317).
 */
export function sessionNotFoundCopy(host: string, effort: string): NotFoundCopy {
  // /settings/nope falls through to the effort routes (a connection may be named "settings", so no route claims
  // the path): with no such host, it was a Settings section that does not exist (EFT-263).
  if (host === "settings")
    return { heading: "Settings", title: "No such settings section", description: `Settings has no section named “${effort}”.`,
      back: { label: "Open Settings", to: "/settings" } };
  const where = host === "local" ? "this Mac" : `“${host}”`;
  return {
    heading: "Effort not found",
    title: `No effort named “${effort}”`,
    description: `No effort or Rex session named “${effort}” is on ${where}. The link may be old: the session may have been closed or renamed. An archived effort's blocks are in Settings → Archived.`,
    action: { label: "Archived blocks", to: "/settings/archived" },
  };
}

/** A project link whose key parses but names no project this app knows: say the project is unknown. */
export function projectNotFoundCopy(project: { host: string; root: string }): NotFoundCopy {
  const where = project.host === "local" ? "this Mac" : `“${project.host}”`;
  return {
    heading: "Project dashboard",
    title: "Project not found",
    description: `No project at ${project.root} is known on ${where}. The link may be old: the project's efforts may have been archived or its folder moved.`,
    action: { label: "Archived blocks", to: "/settings/archived" },
  };
}
