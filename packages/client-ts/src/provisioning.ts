type BoundLead = { project: string; effort: string; block: string; session: string; kind: "claude" | "codex" };
export type LeadBindingResult = BoundLead | { detached: BoundLead & { kind: "codex"; terminal: true } } | null;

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
export type ProjectGitSetup = { host: "local"; effort: string; expectedProject?: string };
export type ProjectGitStatus = "plain" | "unborn" | "ready" | "workspace";
export type ProjectLeadBindingRequest = { host: "local"; effort: string; block: string; project: string };
export type ProjectProvider = { agent: string; existing: boolean };
export type ProvisioningOperations = {
  "project.provider": [LocalProjectSelection, ProjectProvider];
  "project.git": [ProjectGitSetup, ProjectGitStatus];
  "project.lead.binding": [ProjectLeadBindingRequest, LeadBindingResult];
  "effort.create": [EffortCreate, ProvisioningReceipt];
  "effort.init": [EffortInit, ProvisioningReceipt];
  "project.inspect": [LocalProjectSelection, InspectedProject];
  "project.lead.open": [ProjectLeadOpen, ProvisioningReceipt];
  "provisioning.lookup": [ProvisioningId, ProvisioningReceipt | null];
  "provisioning.resume": [ProvisioningId, ProvisioningReceipt | null];
};

export const PROVISIONING_TIMEOUT_MS = 660_000;
export const PROVISIONING_REPLY_TIMEOUT_MS = PROVISIONING_TIMEOUT_MS + 5_000;
