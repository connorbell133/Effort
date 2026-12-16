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

export interface NotFoundCopy {
  heading: string;
  title: string;
  description: string;
  action?: { label: string; to: "/settings/archived" | "/settings/connections" };
  back?: { label: string; to: "/settings" };
}

/**
 * What a link to `/$host/$effort[/$block]` that leads nowhere says (EFT-322). The route's parts are a host, an
 * effort and a block, so the copy names them as such: an unknown host is a missing connection, not a session.
 * `hosts` are the connections this app has (null while they load: the host is not judged unknown yet).
 */
export function sessionNotFoundCopy(host: string, effort: string, hosts: readonly string[] | null): NotFoundCopy {
  // /settings/nope falls through to the effort routes (a connection may be named "settings", so no route claims
  // the path): with no such host, it was a Settings section that does not exist (EFT-263).
  if (host === "settings" && !hosts?.includes(host))
    return { heading: "Settings", title: "No such settings section", description: `Settings has no section named “${effort}”.`,
      back: { label: "Open Settings", to: "/settings" } };
  if (host !== "local" && hosts && !hosts.includes(host))
    return {
      heading: "Host not found",
      title: `No host named “${host}”`,
      description: `This link is for an effort on “${host}”, and this app has no connection by that name. The link may be mistyped, or the connection was removed.`,
      action: { label: "Connections", to: "/settings/connections" },
    };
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
