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
/** What joining a project does to the settings in effect. Keys are dotted, values are as text. */
export type EffortProjectEffect = {
  /** Settings the project takes from this effort, for every effort in it. */
  adopted: string[];
  /** Project-owned settings whose value changes for this effort; `from` is null where it had none. */
  changed: { key: string; from: string | null; to: string }[];
  /** Project-owned settings in effect for this effort now that nothing would set after it joins. */
  dropped: string[];
  /** Checkout policy fields that change for this effort. A field the effort sets itself keeps its own value. */
  checkout: { key: string; from: string; to: string }[];
};
/** One existing project. `revision` covers the effort's association and the effect shown: an assignment sends it back. */
export type EffortProjectChoice = { key: string; name: string; root: string; revision: string } & (
  | { effect: EffortProjectEffect; problem?: undefined }
  | { effect?: undefined; problem: { code: EffortProjectProblem; message: string } });
/** The owner's current answer for one registered effort. */
export type EffortProject = {
  host: "local"; effort: string; label: string; session: string | null;
  project: { key: string; name: string } | null;
  /** The owner's projects with a saved root whose folder is still present. Empty when `problem` refuses them all. */
  projects: EffortProjectChoice[];
  /** Why the owner would refuse any assignment of this effort now. */
  problem?: { code: EffortProjectProblem; message: string };
};
export type EffortProjectProblem = "session_unrecorded" | "session_changed" | "session_shared" | "already_assigned"
  | "project_unusable" | "project_missing" | "settings_conflict" | "revision_conflict";
export type EffortProjectAssign = ProvisioningId & {
  host: "local"; effort: string; session: string; revision: string; project: string;
};
export type InspectedProject = {
  host: string; key: string; name: string; root: string; selected: string;
  known: { host: string; effort: string; block: string } | null;
};
export type ProvisionedEffort = {
  host: "local"; name: string; session: string; path: string; orchestrator?: string | null;
  disposition?: "created" | "reused"; terminalOnly?: boolean; project?: { key: string; name: string };
};
export type ProvisioningOperation = "effort.create" | "effort.init" | "effort.project.assign" | "project.lead.open";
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
  "effort.project.inspect": [{ host: "local"; effort: string }, EffortProject];
  "effort.project.assign": [EffortProjectAssign, ProvisioningReceipt];
  "project.inspect": [LocalProjectSelection, InspectedProject];
  "project.lead.open": [ProjectLeadOpen, ProvisioningReceipt];
  "provisioning.lookup": [ProvisioningId, ProvisioningReceipt | null];
  "provisioning.resume": [ProvisioningId, ProvisioningReceipt | null];
};

export const PROVISIONING_TIMEOUT_MS = 660_000;
export const PROVISIONING_REPLY_TIMEOUT_MS = PROVISIONING_TIMEOUT_MS + 5_000;
