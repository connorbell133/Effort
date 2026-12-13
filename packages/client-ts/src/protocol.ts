export const ENGINE_PROTOCOL_VERSION = 1;
export const operations = [
  "block.send", "block.sendLocal", "signal.ask", "signal.done", "signal.wait",
  "portfolio", "board", "archived", "handoff", "profiles",
  "settings", "settings.global", "project.config", "notes", "burst.check",
  "upkeep.preview", "upkeep.apply", "operation.lookup", "checkout.hold", "checkout.release",
  "checkout.holds", "checkout.writer", "checkout.changed", "checkout.list", "checkout.touched",
  "burst.create", "pr.open", "pr.checks", "proof.post", "recorder.request",
  "recorder.answer", "checkout.action", "checkout.run", "switch.check", "switch.harness",
  "harness.commands", "harness.models", "harness.profileModels",
  "screen", "call", "block", "poll", "linear-credential-changed",
  "verdict.accept", "verdict.reject", "queue.defer", "queue.start", "queue.cancel",
  "queue.move",
] as const;
export type EngineOperation = typeof operations[number];
export const legacyOperations = [
  "portfolio", "board", "archived", "handoff", "screen", "call", "block", "poll", "linear-credential-changed",
] as const satisfies readonly EngineOperation[];

const hostOperations: ReadonlySet<EngineOperation> = new Set<EngineOperation>([
  "harness.profileModels", "operation.lookup", "profiles", "settings", "settings.global", "project.config", "notes", "checkout.touched",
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

type HarnessBlock = { block: string; harness?: string | null };
export type HarnessKind = "claude" | "codex" | "opencode";
export interface SlashCommand {
  name: string;
  description: string;
  source: "built-in" | "personal" | "project" | "plugin";
  sigil?: "$";
}
export interface HarnessModel { id: string; label: string; description: string }
export interface BlockModels {
  harness: HarnessKind;
  models: HarnessModel[];
  efforts: string[];
  effortLine?: string;
  fast: boolean;
  current: { model: string | null; effort: string | null; fast: boolean | null };
  channel?: { send: "server" | "typed"; steer: boolean; approvals: boolean; live: boolean };
}

// Keep opaque results unknown until the corresponding contract is published.
type Contracts = {
  board: [BoardParams, Board];
  "operation.lookup": [LookupParams, OperationReceipt | null];
  "burst.create": [BurstParams, BurstCreateReceipt];
  portfolio: [Record<string, never>, WireObject[]];
  "harness.commands": [HarnessBlock, SlashCommand[]];
  "harness.models": [HarnessBlock, BlockModels | null];
  "harness.profileModels": [{ kind: HarnessKind }, { models: HarnessModel[]; efforts: string[] } | HarnessModel[]];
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
