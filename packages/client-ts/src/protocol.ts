export const ENGINE_PROTOCOL_VERSION = 1;
export const operations = [
  "block.send", "block.sendLocal", "signal.ask", "signal.done", "signal.wait",
  "terminal.capture", "terminal.history", "terminal.live", "terminal.key", "terminal.answer", "terminal.approve", "terminal.place",
  "terminal.detach", "terminal.reopen", "port.lease", "service.start",
  "portfolio", "board", "archived", "handoff", "profiles",
  "settings", "settings.global", "project.config", "notes", "burst.check",
  "upkeep.preview", "upkeep.apply", "operation.lookup", "checkout.hold", "checkout.release",
  "checkout.holds", "checkout.writer", "checkout.changed", "checkout.list", "checkout.touched",
  "burst.create", "pr.open", "pr.checks", "proof.post", "recorder.request",
  "recorder.answer", "checkout.action", "checkout.run", "switch.check", "switch.harness",
  "screen", "call", "block", "poll", "linear-credential-changed",
  "verdict.accept", "verdict.reject", "queue.defer", "queue.start", "queue.cancel",
  "queue.move",
] as const;
export type EngineOperation = typeof operations[number];
export const legacyOperations = [
  "portfolio", "board", "archived", "handoff", "screen", "call", "block", "poll", "linear-credential-changed",
] as const satisfies readonly EngineOperation[];

const hostOperations: ReadonlySet<EngineOperation> = new Set<EngineOperation>([
  "operation.lookup", "terminal.capture", "terminal.history", "terminal.live", "upkeep.preview", "upkeep.apply", "profiles", "settings", "settings.global", "project.config", "notes", "checkout.touched",
  "pr.open", "pr.checks", "proof.post", "recorder.answer", "verdict.accept", "queue.cancel", "queue.move",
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

interface TerminalApproval {
  id: number | string;
  kind: "command" | "file";
  command: string | null;
  cwd: string | null;
  reason: string | null;
  files: string[];
  at: string | null;
}

export interface TerminalOperations {
  "terminal.capture": [Block & { lines: number }, { block: string; text: string }];
  "terminal.history": [Block & { query?: TranscriptQuery }, TranscriptSlice];
  "terminal.live": [{ block: string }, { approvals: TerminalApproval[]; text: string | null }];
  "terminal.key": [Block & Mutation & { keys: string[] }, Receipt<{ block: string; name: string; keys: string[] }>];
  "terminal.place": [Mutation, Receipt<{ moved: string[] }>];
  "terminal.detach": [Mutation, Receipt<{ moved: string[] }>];
  "terminal.answer": [Block & Mutation & { kind: "codex-hooks"; label: string }, Receipt<{ applied: boolean }>];
  "terminal.approve": [Block & Mutation & { approvalId: number | string; decision: string }, Receipt<{ applied: boolean }>];
  "terminal.reopen": [Block & Mutation, Receipt<{ effort: string; block: string; session: string; agent: string; reopened: boolean }>];
  "port.lease": [Block & Mutation, Receipt<{ block: string; name: string; port: number }>];
  "service.start": [Mutation & { name: string; words: string[]; cwd: string; callerBlock?: string },
    Receipt<{ block: string; name: string; port: number; label: string; cwd: string; cmd: string }>];
}

// Keep opaque results unknown until the corresponding contract is published.
type Contracts = TerminalOperations & {
  board: [BoardParams, Board];
  "operation.lookup": [LookupParams, OperationReceipt | null];
  "burst.create": [BurstParams, BurstCreateReceipt];
  portfolio: [Record<string, never>, WireObject[]];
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
