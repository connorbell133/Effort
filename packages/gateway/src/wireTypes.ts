export interface NamedRow { name: string }
export interface RoutedSummary extends NamedRow { live: boolean; away?: boolean }
export interface RoutedRevision { host: string; epoch: string; sequence: number; observedAt: string }

export type RoutedPatch = { summary: RoutedSummary; boardRevision?: RoutedRevision } |
  ({ effort: string; revision?: RoutedRevision } & (
    { home: NamedRow } | { block: string; fields: unknown } | { fields: unknown } | { prs: unknown }
  ));

export type RoutedEvent = { patch: RoutedPatch } | {
  effort?: string;
  block?: string;
  host?: string;
  portfolio?: boolean;
  setup?: boolean;
  dictation?: boolean;
  hosts?: boolean;
  legacyBoards?: boolean;
  config?: boolean;
};

export interface HostStatus {
  name: string;
  url: string;
  state: "connecting" | "up" | "down" | "outdated" | "locked";
  password?: boolean;
  version: string | null;
  error: string | null;
  efforts: number;
  at: string | null;
  /**
   * How the host takes config writes, from its /bridge/info: "scoped" (`rex-effort serve --http`) accepts only the
   * scoped settings policy's keys, whoever forwards them; absent, every key (a desktop app, or a host from before it said).
   */
  settingsWrites?: "scoped";
}

export interface CreatedEffort extends NamedRow {
  host?: string;
  session: string;
  path: string;
  orchestrator?: string | null;
  disposition?: "created" | "reused";
  terminalOnly?: boolean;
}
