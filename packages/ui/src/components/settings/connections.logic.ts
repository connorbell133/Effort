// What Settings → Connections may show and offer, from what the client's bridge has. Reading connections (`hosts`)
// and changing them (`hostSet`) are separate: the browser reads its bridge's connections but cannot change them, so
// it shows the same list read-only instead of none (EFT-326).
import type { HostStatus } from "../../shared/hostIds";

/** none: this bridge cannot list connections. read: it lists them, changes are made elsewhere. edit: both. */
export type ConnectionsAccess = "none" | "read" | "edit";

export function connectionsAccess(bridge: { hosts?: unknown; hostSet?: unknown }): ConnectionsAccess {
  if (typeof bridge.hosts !== "function") return "none";
  return typeof bridge.hostSet === "function" ? "edit" : "read";
}

/** Whether this client can read a connection's own setup checks (Settings → Connections ▸ Setup). */
export const canReadHostSetup = (bridge: { localOnly?: readonly string[] }): boolean => !bridge.localOnly?.includes("setupStatus");

/** Where connections are changed when this client cannot: the desktop app beside the bridge serving the page. */
export const EDIT_ELSEWHERE = "Connections and their passwords are changed in the Effort desktop app on the machine serving this page.";

/**
 * What to do about a locked connection, naming only a control this client has. The host's answer itself
 * (`host.error`) says whether a password is missing or refused; `host.password` says whether one is saved.
 */
export function lockedRemedy(host: Pick<HostStatus, "state" | "password">, access: ConnectionsAccess): string | null {
  if (host.state !== "locked") return null;
  if (access === "edit") return host.password ? "Enter the current one under Edit connection." : "Add it under Edit connection.";
  return host.password
    ? "Enter the current one in the Effort desktop app on the machine serving this page."
    : "Add it in the Effort desktop app on the machine serving this page.";
}
