export interface NamedRow { name: string }
export interface RoutedSummary extends NamedRow { live: boolean }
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
}

export interface CreatedEffort extends NamedRow {
  host?: string;
  session: string;
  path: string;
  orchestrator?: string | null;
  disposition?: "created" | "reused";
  terminalOnly?: boolean;
}
