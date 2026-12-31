import { EngineError, type BoardRevision, type EngineOperation, type EngineResult, type WireObject } from "./protocol.js";
import type { LaunchProgress } from "./index.js";
import { equivalentCallerBurstInputs, isCallerBurstCreate } from "./callerBurst.js";

export type RecoveryClass = "read" | "idempotent-write" | "receipted-write" | "external-effect-uncertain" | "long-running";

// Keep the SDK portable. The recovery tests compare this table to the v1 manifest.
const recoveryClasses = {
  "board": "read",
  "operation.lookup": "read",
  "portfolio": "read",
  "archived": "read",
  "handoff": "read",
  "profiles": "read",
  "settings": "read",
  "settings.global": "read",
  "project.config": "read",
  "notes": "read",
  "call": "read",
  "block": "read",
  "block.diff": "read",
  "harness.commands": "read",
  "harness.models": "read",
  "harness.profileModels": "read",
  "harness.catalog": "read",
  "screen": "read",
  "poll": "external-effect-uncertain",
  "linear-credential-changed": "external-effect-uncertain",
  "burst.check": "read",
  "burst.create": "receipted-write",
  "block.send": "external-effect-uncertain",
  "block.sendLocal": "external-effect-uncertain",
  "signal.ask": "external-effect-uncertain",
  "signal.done": "external-effect-uncertain",
  "signal.wait": "long-running",
  "verdict.accept": "external-effect-uncertain",
  "verdict.reject": "external-effect-uncertain",
  "queue.defer": "long-running",
  "queue.start": "long-running",
  "queue.cancel": "external-effect-uncertain",
  "queue.move": "external-effect-uncertain",
  "upkeep.preview": "read",
  "upkeep.apply": "long-running",
  "checkout.hold": "idempotent-write",
  "checkout.release": "idempotent-write",
  "checkout.holds": "read",
  "checkout.writer": "external-effect-uncertain",
  "checkout.changed": "read",
  "checkout.list": "read",
  "checkout.touched": "external-effect-uncertain",
  "pr.open": "external-effect-uncertain",
  "pr.checks": "external-effect-uncertain",
  "pr.status": "read",
  "proof.post": "external-effect-uncertain",
  "proof.scope": "read",
  "recorder.request": "receipted-write",
  "recorder.answer": "receipted-write",
  "recorder.lookup": "read",
  "checkout.action": "long-running",
  "checkout.run": "long-running",
  "switch.check": "read",
  "switch.harness": "long-running",
  "terminal.capture": "read",
  "terminal.history": "read",
  "terminal.key": "receipted-write",
  "terminal.place": "receipted-write",
  "terminal.detach": "receipted-write",
  "terminal.reopen": "receipted-write",
  "port.lease": "receipted-write",
  "service.start": "receipted-write",
  "window.run": "receipted-write",
  "window.run.lookup": "read",
  "archived.screen": "read",
  "effort.create": "receipted-write",
  "effort.init": "receipted-write",
  "effort.project.inspect": "read",
  "effort.project.assign": "receipted-write",
  "project.inspect": "read",
  "project.folders": "read",
  "project.lead.open": "receipted-write",
  "provisioning.lookup": "read",
  "provisioning.resume": "receipted-write",
  "settings.set": "idempotent-write",
  "settings.patch": "idempotent-write",
  "settings.unset": "idempotent-write",
  "project.config.update": "idempotent-write",
  "prompt.read": "read",
  "prompt.write": "idempotent-write",
  "notes.append": "receipted-write",
  "project.provider": "read",
  "project.git": "idempotent-write",
  "project.lead.binding": "read",
  "terminal.resolve": "read",
  "terminal.attach": "read",
  "checkout.tryHold": "idempotent-write",
  "caller.resolve": "read",
  "terminal.answer": "receipted-write",
  "terminal.approve": "receipted-write",
  "terminal.live": "read",
  "verdict.select": "read",
  "queue.defer.select": "read",
  "queue.list": "read",
  "kickoff.read": "read",
  "kickoff.ack": "external-effect-uncertain",
  "board.details": "read",
  "portfolio.programs": "read",
  "archived.inventory": "read",
  "archived.report": "read",
  "handoff.snapshot": "read",
  "board.prDetails": "read",
  "board.recordingHistory": "read",
  "burst.cli.resolve": "read",
  "burst.cli.check": "read",
  "burst.cli.create": "receipted-write",
  "burst.caller.resolve": "read",
  "burst.caller.check": "read",
  "burst.caller.create": "receipted-write",
  "board.focus": "external-effect-uncertain",
  "board.itemAction": "external-effect-uncertain",
  "board.kickoff": "external-effect-uncertain",
  "transcript.resolve": "read",
  "setup.skills": "read",
  "effort.diagnosis": "read",
  "settings.editor.set": "idempotent-write",
  "settings.editor.patch": "idempotent-write",
  "settings.editor.unset": "idempotent-write",
  "hosts.routes.set": "idempotent-write",
  "hosts.connections.read": "read",
  "hosts.connections.edit": "external-effect-uncertain",
  "hosts.connections.lookup": "read",
  "transcript.slice": "read",
  "transcript.image": "read",
  "transcript.session": "read",
  "diagnostics.incidents.read": "read",
  "diagnostics.incidents.record": "external-effect-uncertain",
  "diagnostics.burst.confirmation": "external-effect-uncertain",
  "diagnostics.trace.begin": "external-effect-uncertain",
  "diagnostics.trace.end": "external-effect-uncertain",
} satisfies Record<EngineOperation, RecoveryClass>;

export const recoveryClassFor = (op: EngineOperation): RecoveryClass => recoveryClasses[op];

export interface RecoveryOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** The current Board watermark when recovering a scoped Board read. */
  board?: { host: string; effort: string; revision?: BoardRevision; retiredEpochs?: readonly string[] };
  /** Recheck the original target and intervening changes before a write-shaped repeat. */
  confirmRepeat?(request: { operation: EngineOperation; params: Readonly<WireObject> }): boolean | Promise<boolean>;
}

export type RecoveryOutcome<Result> =
  | { status: "recovered"; result: Result; receipt?: unknown }
  | { status: "pending" | "missing"; action: "check-receipt"; evidence?: unknown }
  | { status: "uncertain"; action: "confirm-scope" | "inspect-target" | "inspect-status" | "refresh-board" | "check-receipt" | "retry-read"; evidence?: unknown };

type RecoveryRequest = (
  op: EngineOperation, params: WireObject, options: RecoveryOptions, confirm?: () => boolean | Promise<boolean>,
) => Promise<unknown>;

const record = (value: unknown): WireObject | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as WireObject : undefined;

function boardIsCurrent(op: "board" | "board.details", result: unknown, effort: unknown, scope: RecoveryOptions["board"]) {
  const snapshot = record(result);
  if (!snapshot || op === "board" && snapshot.name !== effort) return false;
  if (!scope) return true;
  if (op === "board" && snapshot.host !== scope.host) return false;
  const revision = record(snapshot.revision);
  if (!revision) return !scope.revision && op === "board";
  if (revision.host !== scope.host || typeof revision.epoch !== "string" || typeof revision.sequence !== "number"
    || !Number.isSafeInteger(revision.sequence) || revision.sequence < 0 || scope.retiredEpochs?.includes(revision.epoch)) return false;
  return !scope.revision || revision.epoch !== scope.revision.epoch || revision.sequence >= scope.revision.sequence;
}

const provisioning = new Set<EngineOperation>(["effort.create", "effort.init", "effort.project.assign", "project.lead.open"]);

function receiptQuery(op: EngineOperation, { effort, block, requestId }: WireObject) {
  if (op === "burst.create" || isCallerBurstCreate(op))
    return { op: "operation.lookup", params: { effort, requestId }, operation: "burst.create" } as const;
  if (op === "provisioning.resume" || provisioning.has(op))
    return { op: "provisioning.lookup", params: { requestId }, operation: op === "provisioning.resume" ? undefined : op } as const;
  if (op === "recorder.request" || op === "recorder.answer")
    return { op: "recorder.lookup", params: { operation: op, effort, block, requestId }, operation: op } as const;
}

/**
 * A v1 lookup exposes the durable ID but has no input fingerprint. Catch
 * changed-input reuse among recent writes on this client before dispatch.
 * Callers retain unique IDs and their inputs across clients and restarts.
 */
export function trackReceiptInputs() {
  const recent = new Map<string, string>();
  let retainedLength = 0;
  return (op: EngineOperation, params: WireObject) => {
    const query = receiptQuery(op, params);
    if (!query || op === "provisioning.resume" || typeof params.requestId !== "string") return;
    const scope = query.op === "recorder.lookup" ? [op, params.effort] : [query.op];
    const key = JSON.stringify([...scope, params.requestId]);
    const fields = Object.keys(params).sort().map(name => [name, params[name]]);
    const input = JSON.stringify([op, fields]);
    const previous = recent.get(key);
    if (previous !== undefined && previous !== input) {
      const [previousOp, previousFields] = JSON.parse(previous) as [EngineOperation, Array<[string, unknown]>];
      if (!equivalentCallerBurstInputs(previousOp, Object.fromEntries(previousFields), op, params))
        throw new EngineError("invalid_request", "This request ID already identifies different inputs on this client.");
    }
    const retained = previous ?? input;
    const length = key.length + retained.length;
    if (length > 256_000) return;
    recent.delete(key);
    recent.set(key, retained);
    if (previous === undefined) retainedLength += length;
    while (recent.size > 256 || retainedLength > 256_000) {
      const oldest = recent.entries().next();
      if (oldest.done) break;
      const [key, input] = oldest.value;
      retainedLength -= key.length + input.length;
      recent.delete(key);
    }
  };
}

function lookupResult(query: NonNullable<ReturnType<typeof receiptQuery>>, evidence: unknown): RecoveryOutcome<unknown> {
  if (evidence === null) return { status: "missing", action: "check-receipt" };
  const receipt = record(evidence);
  const result = query.op === "provisioning.lookup" ? receipt : record(receipt?.result);
  const correlated = query.op === "operation.lookup"
    ? result?.requestId === query.params.requestId && result?.effort === query.params.effort
    : receipt?.requestId === query.params.requestId;
  if (!receipt || !result || !correlated
    || (query.operation ? receipt.operation !== query.operation : !provisioning.has(receipt.operation as EngineOperation)))
    return { status: "uncertain", action: "inspect-target" };

  const phase = result.phase ?? result.status;
  if (phase === "in_progress" || phase === "starting" || phase === "queued")
    return { status: "pending", action: "check-receipt", evidence };
  if (query.op === "operation.lookup" && (phase === "started" || phase === "failed")
    || query.op === "provisioning.lookup" && (phase === "complete" || phase === "failed")
    || query.op === "recorder.lookup" && (phase === "requested" || phase === "recorded" || phase === "blocked" || phase === "refused"))
    return { status: "recovered", result, receipt };
  return { status: "uncertain", action: "inspect-target", evidence };
}

class RepeatUnconfirmed extends Error {}

/** A lost outcome remains an after-dispatch EngineError. Recovery stays on the originating client. */
export class EngineRecoveryError<Result = unknown> extends EngineError {
  readonly operation: EngineOperation;
  readonly recoveryClass: RecoveryClass;
  readonly requestId?: string;
  #params: WireObject;
  #progress?: Readonly<LaunchProgress>;
  #perform: (options: RecoveryOptions) => Promise<RecoveryOutcome<Result>>;
  #inFlight?: Promise<RecoveryOutcome<Result>>;

  constructor(error: EngineError, op: EngineOperation, params: WireObject, request: RecoveryRequest, progress?: LaunchProgress) {
    super(error.code, error.message, { cause: error, afterDispatch: true });
    this.operation = op;
    this.recoveryClass = recoveryClasses[op];
    this.requestId = typeof params.requestId === "string" ? params.requestId : undefined;
    this.#params = params;
    this.#progress = progress && Object.freeze({ ...progress });
    this.#perform = async options => {
      const action = this.recoveryClass === "read" ? "retry-read" : this.recoveryClass === "long-running" ? "inspect-status" : "inspect-target";
      if (this.recoveryClass === "external-effect-uncertain" || this.recoveryClass === "long-running")
        return { status: "uncertain", action, ...(this.progress && { evidence: this.progress }) };
      const lookup = this.recoveryClass === "receipted-write" && receiptQuery(op, params);
      if (this.recoveryClass === "receipted-write" && !this.requestId) return { status: "uncertain", action };
      const repeat = this.recoveryClass !== "read" && !lookup;
      if (repeat && !options.confirmRepeat) return { status: "uncertain", action: "confirm-scope" };
      const confirm = repeat ? async () => {
        if (await options.confirmRepeat?.({ operation: op, params: structuredClone(params) }) !== true) throw new RepeatUnconfirmed();
        return true;
      } : undefined;
      const board = options.board && structuredClone(options.board);
      const boardRead = op === "board" || op === "board.details";
      if (boardRead && board && (board.effort !== params.effort || board.revision && board.revision.host !== board.host))
        return { status: "uncertain", action: "refresh-board" };
      try {
        if (lookup) {
          const result = lookupResult(lookup, await request(lookup.op, lookup.params, options));
          return result as RecoveryOutcome<Result>;
        }
        const result = await request(op, params, options, confirm);
        if (boardRead && !boardIsCurrent(op, result, params.effort, board)) return { status: "uncertain", action: "refresh-board" };
        if (repeat && this.recoveryClass === "receipted-write" && op !== "notes.append") {
          const status = record(result)?.status;
          if (status === "in_progress") return { status: "pending", action: "check-receipt", evidence: result };
          if (status !== "done") return { status: "uncertain", action, evidence: result };
        }
        return { status: "recovered", result: result as Result };
      } catch (error) {
        if (error instanceof RepeatUnconfirmed) return { status: "uncertain", action: "confirm-scope" };
        if (lookup && error instanceof EngineError && (error.code === "unsupported_operation" || error.code === "unsupported_version"))
          return { status: "uncertain", action: "inspect-target" };
        return { status: "uncertain", action: lookup ? "check-receipt" : action };
      }
    };
  }

  /** Use the original selectors when inspecting an uncertain external effect. */
  get originalParams(): Readonly<WireObject> { return structuredClone(this.#params); }
  get progress(): Readonly<LaunchProgress> | undefined { return this.#progress; }

  /** Run one scoped recovery attempt. Concurrent observers share the attempt. */
  recover(options: RecoveryOptions = {}): Promise<RecoveryOutcome<Result>> {
    return this.#inFlight ??= this.#perform(options).finally(() => { this.#inFlight = undefined; });
  }
}

export function recoverableError<K extends EngineOperation>(
  error: unknown, op: K, payload: WireObject, request: RecoveryRequest, progress?: LaunchProgress,
) {
  return error instanceof EngineError && (error.code === "disconnected_after_dispatch" || error.code === "timeout_after_dispatch")
    ? new EngineRecoveryError<EngineResult<K>>(error, op, op === "hosts.connections.edit"
      ? { ownerId: payload.ownerId, requestId: payload.requestId } : payload, request, progress) : error;
}
