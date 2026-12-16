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
