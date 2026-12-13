export type LocalProjectSelection = { host: "local" } & (
  | { effort: string; checkout?: never }
  | { checkout: string; effort?: never }
);
export type ProvisioningId = { requestId: string };
export type EffortCreate = ProvisioningId & {
  host: "local"; name: string; checkout: string; expectedProject: string; agent?: string; model?: string; level?: string;
};
export type EffortInit = ProvisioningId & { host: "local"; session: string };
export type ProjectLeadOpen = LocalProjectSelection & ProvisioningId & { expectedProject: string; agent?: string };
export type InspectedProject = {
  host: string; key: string; name: string; root: string; selected: string;
  known: { host: string; effort: string; block: string } | null;
};
export type ProvisionedEffort = {
  host: "local"; name: string; session: string; path: string; orchestrator?: string | null;
  disposition?: "created" | "reused"; terminalOnly?: boolean;
};
export type ProvisioningOperation = "effort.create" | "effort.init" | "project.lead.open";
export type ProvisioningReceipt = ProvisioningId & { operation: ProvisioningOperation } & (
  | { phase: "complete"; effort: ProvisionedEffort }
  | { phase: "in_progress" | "uncertain" | "failed"; message: string; problem?: Record<string, unknown> }
);
export type ProvisioningOperations = {
  "effort.create": [EffortCreate, ProvisioningReceipt];
  "effort.init": [EffortInit, ProvisioningReceipt];
  "project.inspect": [LocalProjectSelection, InspectedProject];
  "project.lead.open": [ProjectLeadOpen, ProvisioningReceipt];
  "provisioning.lookup": [ProvisioningId, ProvisioningReceipt | null];
  "provisioning.resume": [ProvisioningId, ProvisioningReceipt | null];
};

export const PROVISIONING_TIMEOUT_MS = 660_000;
