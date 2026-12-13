import type { ProvisioningOperations } from "./provisioning.js";
export * from "./provisioning.js";

export const ENGINE_PROTOCOL_VERSION = 1;
export const operations = [
  "block.send", "block.sendLocal", "signal.ask", "signal.done", "signal.wait",
  "terminal.capture", "terminal.history", "terminal.key", "terminal.place",
  "terminal.detach", "terminal.reopen", "port.lease", "service.start",
  "portfolio", "board", "archived", "handoff", "profiles",
  "settings", "settings.global", "project.config", "notes",
  "effort.create", "effort.init", "project.inspect", "project.lead.open", "project.provider", "project.git", "project.lead.binding", "provisioning.lookup", "provisioning.resume", "burst.check",
  "upkeep.preview", "upkeep.apply", "operation.lookup", "checkout.hold", "checkout.release",
  "checkout.holds", "checkout.writer", "checkout.changed", "checkout.list", "checkout.touched",
  "burst.create", "pr.open", "pr.checks", "proof.post", "recorder.request",
  "recorder.answer", "checkout.action", "checkout.run", "switch.check", "switch.harness",
  "archived.screen", "screen", "call", "block", "poll", "linear-credential-changed",
  "verdict.accept", "verdict.reject", "queue.defer", "queue.start", "queue.cancel",
  "queue.move",
  "settings.set", "settings.patch", "settings.unset", "project.config.update", "prompt.read", "prompt.write", "notes.append",
] as const;
export type EngineOperation = typeof operations[number];
export const legacyOperations = [
  "portfolio", "board", "archived", "handoff", "screen", "call", "block", "poll", "linear-credential-changed",
] as const satisfies readonly EngineOperation[];

const hostOperations: ReadonlySet<EngineOperation> = new Set<EngineOperation>([
  "settings.set", "settings.patch", "settings.unset", "project.config.update", "prompt.read", "prompt.write", "notes.append",
  "operation.lookup", "archived.screen", "terminal.capture", "terminal.history", "profiles", "settings", "settings.global", "project.config", "notes", "checkout.touched",
  "pr.open", "pr.checks", "proof.post", "recorder.answer", "verdict.accept", "queue.cancel", "queue.move",
  "project.inspect", "project.provider", "project.git", "provisioning.lookup", "provisioning.resume",
]);
export const engineOperationNeedsRex = (op: EngineOperation) => !hostOperations.has(op);

export type WireObject = Record<string, unknown>;
export interface BoardRevision {
  host: string;
  epoch: string;
  sequence: number;
  observedAt: string;
}
export type WorkSource = "ready" | "unconfigured" | "disconnected" | "loading" | "unavailable" | "stale";
export interface Board {
  name: string;
  session: string;
  host: string;
  orchestrator: string | null;
  leadProject?: string;
  blocks: WireObject[];
  inbox: WireObject[];
  prs: WireObject[];
  checkouts?: WireObject[];
  queue?: WireObject[];
  tickets: WireObject[];
  actions?: WireObject[];
  workSources?: { github: WorkSource; linear: WorkSource };
  at: string;
  revision?: BoardRevision;
  notices?: { done: string; ask: string };
  prs_at?: string | null;
  engine?: "serve" | "board" | null;
}
export type RexEvent = { event: string; session?: string; block?: string };
export type Patch =
  | ({ effort: string; revision?: BoardRevision } & (
    | { block: string; fields: WireObject }
    | { fields: Partial<Board> }
    | { prs: WireObject[] }
    | { home: Board }
  ))
  | { summary: WireObject; boardRevision?: BoardRevision };

export type BoardParams = { effort: string };
export type LookupParams = BoardParams & { requestId: string };
export type BurstParams = LookupParams & {
  task: string;
  profile?: string;
  repo?: string;
  dir?: string;
  base?: string;
  name?: string;
  parent?: string;
  after?: string;
  skills?: string[];
  without?: string[];
};
export type BurstCreateReceipt = LookupParams & (
  | { phase: "started"; name: string; block: string; label: string; harness: "settled" | "waiting" }
  | { phase: "queued" | "starting"; name: string; queueId: string; after: string; afterName: string }
  | { phase: "in_progress" | "failed" | "uncertain"; block?: string; message: string }
);
export interface OperationReceipt {
  operation: "burst.create";
  host: string;
  createdAt: string;
  updatedAt: string;
  resources?: { session?: string; block?: string; checkout?: string; queue?: string; thread?: string };
  evidence?: { rexBlock: "present" | "absent" | "unavailable" };
  result: BurstCreateReceipt;
}


export interface TranscriptQuery {
  log?: string;
  rev?: number;
  before?: number;
  start?: number;
  limit?: number;
  continuity?: { history: string; offset: number; digest: string };
}
export interface TranscriptSlice {
  log: string;
  rev: number;
  total: number;
  start: number;
  messages: WireObject[];
  changed: Array<[number, WireObject]>;
  binding?: { block: string; session: string; kind: string };
  continuity?: TranscriptQuery["continuity"];
  restored?: true;
}
type Effort = { effort: string };
type Block = Effort & { block: string };
type Mutation = Effort & { requestId: string };
type Receipt<T> =
  | { status: "done"; value: T }
  | { status: "in_progress" | "uncertain"; message: string };

export interface TerminalOperations {
  "terminal.capture": [Block & { lines: number }, { block: string; text: string }];
  "terminal.history": [Block & { query?: TranscriptQuery }, TranscriptSlice];
  "terminal.key": [Block & Mutation & { keys: string[] }, Receipt<{ block: string; name: string; keys: string[] }>];
  "terminal.place": [Mutation, Receipt<{ moved: string[] }>];
  "terminal.detach": [Mutation, Receipt<{ moved: string[] }>];
  "terminal.reopen": [Block & Mutation, Receipt<{ effort: string; block: string; session: string; agent: string; reopened: boolean }>];
  "port.lease": [Block & Mutation, Receipt<{ block: string; name: string; port: number }>];
  "service.start": [Mutation & { name: string; words: string[]; cwd: string; callerBlock?: string },
    Receipt<{ block: string; name: string; port: number; label: string; cwd: string }>];
}

type SettingTarget = { scope: SettingsScope; key: string };
type PromptTarget = { effort: string; name: string };
export type SettingsScope = { kind: "global" } | { kind: "effort"; effort: string };

export type SettingRow = { key: string; area: string; value?: unknown; problem: string; source: "project" | "effort" | "global" | "built-in" | "" };
export type Note = { n: number; at: string | null; text: string };
export type PromptFile = { name: string; path: string; text: string; source: "global" | "built-in"; builtin: boolean };
export type ProjectConfig = {
  host: string;
  key: string;
  root: string;
  name: string;
  folders: { path: string; repo?: string; prefixes?: string[] }[];
  linear_projects: { id: string; name?: string }[];
  conflicts: { key: string; efforts: string[] }[];
  burst: WireObject;
  jj_enabled?: boolean;
  bootstrap?: { copy?: string[]; setup?: string };
};

// Keep opaque results unknown until the corresponding contract is published.
type Contracts = TerminalOperations & ProvisioningOperations & {
  settings: [BoardParams, SettingRow[]];
  "settings.global": [Record<string, never>, SettingRow[]];
  "project.config": [BoardParams, ProjectConfig];
  notes: [BoardParams, Note[]];
  "settings.set": [SettingTarget & { value: string }, SettingRow[]];
  "settings.patch": [SettingTarget & { fields: Record<string, string> }, SettingRow[]];
  "settings.unset": [SettingTarget, SettingRow[]];
  "project.config.update": [{ effort: string; changes: Record<string, string | null> }, ProjectConfig];
  "prompt.read": [PromptTarget, PromptFile];
  "prompt.write": [PromptTarget & { text: string | null }, PromptFile];
  "notes.append": [{ effort: string; requestId: string; text: string }, Note[]];
  board: [BoardParams, Board];
  "operation.lookup": [LookupParams, OperationReceipt | null];
  "burst.create": [BurstParams, BurstCreateReceipt];
  portfolio: [Record<string, never>, WireObject[]];
  "archived.screen": [{ block: string }, string | null];
  screen: [{ block: string; bytes?: number }, string];
  poll: [{ effort?: string }, { ok: true }];
  call: [{ method: "session.list" }, { sessions: { session_id: string; label: string }[] }];
};
export type EngineParams<K extends EngineOperation> = K extends keyof Contracts ? Contracts[K][0] : WireObject;
export type EngineResult<K extends EngineOperation> = K extends keyof Contracts ? Contracts[K][1] : unknown;

export const rejections = ["invalid_request", "unsupported_version", "unsupported_operation", "operation_failed"] as const;
export type EngineErrorCode = typeof rejections[number] | "unavailable_before_dispatch" | "cancelled_before_dispatch"
  | "timeout_after_dispatch" | "disconnected_after_dispatch";

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  readonly afterDispatch: boolean;
  constructor(code: EngineErrorCode, message: string, options?: ErrorOptions & { afterDispatch?: boolean }) {
    super(message, options);
    this.name = "EngineError";
    this.code = code;
    this.afterDispatch = options?.afterDispatch ?? (code === "timeout_after_dispatch" || code === "disconnected_after_dispatch");
  }
}

export function canUseLegacyPath(error: unknown): boolean {
  return error instanceof EngineError && !error.afterDispatch
    && ["unsupported_operation", "unsupported_version", "unavailable_before_dispatch"].includes(error.code);
}
