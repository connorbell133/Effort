/** Bridge methods the host router answers itself; an engine's own handlers have none of them. */
export type HostMethod = "hosts" | "hostSet" | "addProject";

/** One connection, as Settings → Connections shows it. */
export interface HostStatus {
  name: string;
  url: string;
  /**
   * connecting: not answered yet. down: not reachable (error says why). outdated: it answers, with another version.
   * locked: it asks for a bridge password this connection has not got, or has wrong.
   */
  state: "connecting" | "up" | "down" | "outdated" | "locked";
  /** A password is saved for this connection (never the password itself). */
  password?: boolean;
  version: string | null; // the host's Effort version, once it answered
  error: string | null;
  efforts: number; // rows of its portfolio, live or last known
  at: string | null; // ISO time its portfolio was last read
  /**
   * How the host takes config writes, from its /bridge/info: "scoped" (`rex-effort serve --http`) accepts only the
   * scoped settings policy's keys, whoever forwards them; absent, every key (a desktop app, or a host from before it said).
   */
  settingsWrites?: "scoped";
}

/** A connection's name: what follows "@". "local" is this machine and never a connection. */
export const HOST_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const validHostName = (name: unknown): name is string => typeof name === "string" && HOST_NAME.test(name) && name !== "local";

/** The host whose suffix `id` carries, of those configured; null for a local id. */
export function hostOf(id: unknown, hosts: readonly string[]): string | null {
  if (typeof id !== "string") return null;
  const at = id.lastIndexOf("@");
  if (at < 1) return null;
  const host = id.slice(at + 1);
  return hosts.includes(host) ? host : null;
}

