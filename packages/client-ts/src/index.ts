import {
  ENGINE_PROTOCOL_VERSION, EngineError, engineOperationNeedsRex, legacyOperations, operations, rejections,
  type EngineOperation, type EngineParams, type EngineResult, type Patch, type RexEvent, type TranscriptChanged, type WireObject,
} from "./protocol.js";
export * from "./protocol.js";
export * from "./board.js";
export { managedLaunches, type ManagedProvisioning, type ProvisioningAttempt } from "./burstWorkflow.js";
export { EngineRecoveryError, recoveryClassFor, type RecoveryClass, type RecoveryOptions, type RecoveryOutcome } from "./recovery.js";
export { EngineContractError } from "./resultValidation.js";
export type { EngineDiagnostic } from "./eventValidation.js";
import { readPush, type EngineDiagnostic } from "./eventValidation.js";
import { PROVISIONING_REPLY_TIMEOUT_MS } from "./provisioning.js";
import { BURST_REPLY_TIMEOUT_MS } from "./burstWorkflow.js";
import { isCallerBurstCreate } from "./callerBurst.js";
import { recoverableError, recoveryClassFor, trackReceiptInputs } from "./recovery.js";
import { EngineContractError, matchesFrame, matchesResult } from "./resultValidation.js";

export interface Transport {
  write(line: string): void;
  close(): void;
}
export interface Receiver {
  line(line: string): void;
  closed(): void;
}
export interface ClientOptions {
  /** Reconnects must select the same owning host for the lifetime of this client. */
  connect(receiver: Receiver): Transport;
  onEvent?(event: RexEvent): void;
  onPatch?(patch: Patch): void;
  onState?(up: boolean): void;
  /** Reports a malformed incoming frame without exposing its contents. */
  onDiagnostic?(diagnostic: EngineDiagnostic): void;
  retryMs?: number;
  timeoutMs?: number;
  /**
   * Who reads the engine's refusals. "app" asks for wording that names the app's controls instead of CLI flags.
   * It is sent only to an owner that advertises the audience, so older owners never see the field.
   */
  audience?: "app";
}
export type ConnectionState = "disconnected" | "rex-down" | "ready";
export interface Subscription {
  onEvent?(event: RexEvent): void;
  onPatch?(patch: Patch): void;
  onConnectionState?(state: ConnectionState): void;
}

export type LaunchProgress = { kind: "progress" | "diagnostic"; text: string };
export interface RequestOptions {
  onProgress?: (progress: LaunchProgress) => void;
  timeoutMs?: number;
  traceparent?: string;
}
export type TranscriptObserver = {
  changed(event: TranscriptChanged): void;
  disconnected(): void;
};
export type OwnerLink = {
  runtime: "typescript";
  version: 0 | 1;
  /** The owner's reported implementation, or null for an owner released before the field existed. */
  implementation: string | null;
  operations: readonly string[];
  generation: symbol;
  assertCurrent(): void;
  onDisconnect(listener: () => void): () => void;
  subscribeTranscript(observer: TranscriptObserver): () => void;
  requestEngine: Client["requestEngine"];
};

export interface Client {
  start(): void;
  stop(): void;
  up(): boolean;
  connectionState(): ConnectionState;
  ownerLink(signal?: AbortSignal): Promise<OwnerLink>;
  subscribe(listener: Subscription): () => void;
  ready(op: EngineOperation): boolean;
  createEffort(params: EngineParams<"effort.create">, signal?: AbortSignal, options?: RequestOptions): Promise<EngineResult<"effort.create">>;
  registerEffort(params: EngineParams<"effort.init">, signal?: AbortSignal, options?: RequestOptions): Promise<EngineResult<"effort.init">>;
  /** The owner's current project, revision and choices for one registered effort. */
  inspectEffortProject(params: EngineParams<"effort.project.inspect">, signal?: AbortSignal, options?: RequestOptions): Promise<EngineResult<"effort.project.inspect">>;
  /** Assign an unassigned effort to an existing project, bound to the inspected session and revision. */
  assignEffortProject(params: EngineParams<"effort.project.assign">, signal?: AbortSignal, options?: RequestOptions): Promise<EngineResult<"effort.project.assign">>;
  inspectProject(params: EngineParams<"project.inspect">, signal?: AbortSignal, options?: RequestOptions): Promise<EngineResult<"project.inspect">>;
  openProjectLead(params: EngineParams<"project.lead.open">, signal?: AbortSignal, options?: RequestOptions): Promise<EngineResult<"project.lead.open">>;
  lookupProvisioning(params: EngineParams<"provisioning.lookup">, signal?: AbortSignal, options?: RequestOptions): Promise<EngineResult<"provisioning.lookup">>;
  resumeProvisioning(params: EngineParams<"provisioning.resume">, signal?: AbortSignal, options?: RequestOptions): Promise<EngineResult<"provisioning.resume">>;
  requestEngine<K extends EngineOperation>(
    op: K, params: EngineParams<K>, signal?: AbortSignal, options?: RequestOptions,
  ): Promise<EngineResult<K>>;
}

const engineRecord = (value: unknown): value is WireObject =>
  !!value && typeof value === "object" && !Array.isArray(value);

const effortName = (value: unknown) => typeof value === "string" && /^[^/\\\-\0][^/\\\0]*$/.test(value);
const blockId = (value: unknown) => typeof value === "string" && /^block:[\w-]{1,64}$/.test(value);
const bytes = (value: unknown) => value === undefined || typeof value === "number" && Number.isSafeInteger(value) && value > 0;
type Field = (value: unknown) => boolean;

// Unversioned owners predate the v1 request validator.
const legacyFields = {
  portfolio: {},
  board: { effort: effortName },
  archived: { effort: effortName },
  handoff: { effort: effortName },
  screen: { block: blockId, bytes },
  call: { method: (value: unknown) => value === "session.list" },
  block: { block: blockId, method: (value: unknown) => value === "process" },
  poll: { effort: (value: unknown) => value === undefined || effortName(value) },
  "linear-credential-changed": {},
} satisfies Record<typeof legacyOperations[number], Record<string, Field>>;

function validate(op: EngineOperation, params: unknown) {
  if (!operations.includes(op)) throw new EngineError("unsupported_operation", "Unsupported engine operation");
  const invalid = () => new EngineError("invalid_request", "Invalid engine operation parameters");
  if (!engineRecord(params)) throw invalid();
  if (Object.hasOwn(legacyFields, op)) {
    const fields: Record<string, Field> = legacyFields[op as keyof typeof legacyFields];
    if (Object.keys(params).some(key => !Object.hasOwn(fields, key))
      || Object.entries(fields).some(([key, check]) => !check(Object.hasOwn(params, key) ? params[key] : undefined))) throw invalid();
    return;
  }
  if (op === "portfolio.programs") {
    if (Object.keys(params).length) throw invalid();
    return;
  }
  const effortRead = op === "board" || op === "board.details" || op === "archived.inventory";
  const createsBurst = op === "burst.create" || isCallerBurstCreate(op);
  if (!effortRead && op !== "operation.lookup" && !createsBurst) return;
  if (typeof params.effort !== "string" || !/^[^/\\\-\0][^/\\\0]*$/.test(params.effort)) throw invalid();
  if (!effortRead && (typeof params.requestId !== "string" || !/^[a-z0-9_-]{1,128}$/i.test(params.requestId))) throw invalid();
  if (createsBurst) {
    if (typeof params.task !== "string" || params.task.includes("\0")) throw invalid();
  } else if (Object.keys(params).some(key => key !== "effort" && !(op === "operation.lookup" && key === "requestId") && !(op === "board.details" && (key === "expanded" || key === "includeBlockStatus")))) {
    throw invalid();
  }
}

type Negotiated = ({ version: typeof ENGINE_PROTOCOL_VERSION; operations: readonly unknown[]; traceContext: boolean; boardBlockStatus: boolean; upkeepFinishedOnly: boolean; audiences: readonly string[] } | { version: 0 })
  & { implementation: string | null };
function negotiate(reply: unknown): Negotiated {
  if (!engineRecord(reply) || reply.runtime !== "typescript")
    throw new EngineError("unavailable_before_dispatch", "The TypeScript engine did not identify itself");
  // Runtime identity is separate from the v1 dialect tag. Owners released before it existed report none.
  const implementation = typeof reply.implementation === "string" && reply.implementation ? reply.implementation : null;
  if (!Object.hasOwn(reply, "protocol")) return { version: 0, implementation };
  const capability = reply.protocol;
  if (!engineRecord(capability) || capability.version !== ENGINE_PROTOCOL_VERSION
    || !Array.isArray(capability.operations) || !capability.operations.every(op => typeof op === "string"))
    throw new EngineError("unsupported_version", "Unsupported engine capabilities");
  return { version: ENGINE_PROTOCOL_VERSION, operations: capability.operations, traceContext: capability.traceContext === "w3c",
    boardBlockStatus: capability.boardBlockStatus === true,
    upkeepFinishedOnly: capability.upkeepFinishedOnly === true,
    audiences: Array.isArray(capability.audiences) ? capability.audiences.filter(a => typeof a === "string") : [], implementation };
}

const cancelled = () => new EngineError("cancelled_before_dispatch", "Engine request cancelled before dispatch");
function untilDispatch<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelled());
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}


const unavailable = (cause?: unknown) => new EngineError("unavailable_before_dispatch", "Engine unavailable", { cause });

export function createClient(opts: ClientOptions): Client {
  const connect = opts.connect.bind(opts);
  const lifetime = new AbortController();
  const rememberReceiptInput = trackReceiptInputs();
  let peer: Transport | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let generationToken = Symbol('engine-link');
  let up = false;
  let identified = false;
  let versionedPushes = false;
  let stopped = false;
  let next = 1;
  // The host probe survives Rex loss. Keep Rex-dependent discovery on its own probe so it still fails immediately.
  const negotiation: Record<"rex" | "host", Promise<Negotiated> | undefined> = { rex: undefined, host: undefined };
  type Pending = {
    operation: EngineOperation | "ping";
    versioned: boolean;
    needsRex: boolean;
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    onProgress?: RequestOptions["onProgress"];
  };
  const pending = new Map<number, Pending>();
  const ready = (op: EngineOperation) => engineOperationNeedsRex(op) ? up : identified;
  const subscribers = new Set<Subscription>();
  const transcriptObservers = new Set<TranscriptObserver>();
  const disconnectListeners = new Set<() => void>();
  function invalidateOwnerLink() {
    const observers = [...transcriptObservers];
    transcriptObservers.clear();
    for (const observer of observers) observer.disconnected();
    const disconnected = [...disconnectListeners];
    disconnectListeners.clear();
    for (const listener of disconnected) listener();
  }
  let state: ConnectionState = "disconnected";
  const setUp = (v: boolean) => {
    const changed = v !== up;
    up = v;
    const nextState = !identified ? "disconnected" : up ? "ready" : "rex-down";
    if (nextState !== state) {
      state = nextState;
      for (const listener of subscribers) listener.onConnectionState?.(state);
    }
    if (changed) opts.onState?.(v);
  };
  const failPending = (why: string, onlyRex = false) => {
    negotiation.rex = undefined;
    if (!onlyRex) negotiation.host = undefined;
    for (const [id, p] of pending) {
      if (onlyRex && !p.needsRex) continue;
      clearTimeout(p.timer);
      p.reject(new EngineError("disconnected_after_dispatch", why));
      pending.delete(id);
    }
  };

  function receiveReply(m: WireObject, id: number, p: Pending) {
    if ("progress" in m && !("result" in m) && !("error" in m)) {
      if (p.versioned && matchesFrame("progress", m)) p.onProgress?.(m.progress as LaunchProgress);
      else opts.onDiagnostic?.({ frame: "progress", message: "The engine sent an invalid progress frame." });
      return;
    }
    pending.delete(id);
    clearTimeout(p.timer);
    const { operation } = p;
    if (operation === "ping" && "result" in m) {
      try {
        const capability = negotiate(m.result);
        if (!matchesFrame("discoveryResult", m)) throw new EngineContractError(operation, "response", false);
        if (capability.version === ENGINE_PROTOCOL_VERSION) versionedPushes = true;
        p.resolve(capability);
      } catch (error) {
        p.reject(error as Error);
      }
      return;
    }
    // The deployed unversioned owner sends flat envelopes and no rejection code.
    const reply = !p.versioned && !Object.hasOwn(m, "version")
      ? { ...("error" in m ? { code: "operation_failed" } : {}), ...m, version: ENGINE_PROTOCOL_VERSION }
      : m;
    if ("error" in reply) {
      if (!matchesFrame("rejection", reply)) {
        p.reject(new EngineContractError(operation, "response", true));
        return;
      }
      const code = rejections.find(c => c === reply.code) ?? "operation_failed";
      // A busy owner never started the command.
      p.reject(new EngineError(code, String(reply.error), { afterDispatch: code !== "busy" }));
      return;
    }
    if (!matchesFrame("result", reply) || operation === "ping") {
      p.reject(new EngineContractError(operation, "response", true));
      return;
    }
    if (!matchesResult(operation, reply.result)) {
      p.reject(new EngineContractError(operation, "result", recoveryClassFor(operation) !== "read"));
      return;
    }
    p.resolve(reply.result);
  }

  function receive(line: string) {
    let m: unknown;
    try { m = JSON.parse(line); } catch {
      opts.onDiagnostic?.({ frame: "json", message: "The engine sent invalid JSON." });
      return;
    }
    if (!engineRecord(m)) {
      opts.onDiagnostic?.({ frame: "json", message: "The engine frame is not an object." });
      return;
    }
    const id = m.id;
    if (typeof id === "number" && Number.isSafeInteger(id) && pending.has(id)) {
      receiveReply(m, id, pending.get(id)!);
      return;
    }
    const push = readPush(m, !versionedPushes);
    if (!push) return;
    if ("frame" in push) {
      opts.onDiagnostic?.(push);
      return;
    }
    if (push.kind === "link") {
      if (m.version === ENGINE_PROTOCOL_VERSION) versionedPushes = true;
      identified = true;
      if (push.link === "down") failPending("Rex link down", true);
      setUp(push.link === "up");
    } else if (identified && push.kind === "transcript") {
      for (const observer of transcriptObservers) observer.changed(push.event);
    } else if (up && push.kind === "event") {
      opts.onEvent?.(push.event);
      for (const listener of subscribers) listener.onEvent?.(push.event);
    } else if (up && push.kind === "patch") {
      opts.onPatch?.(push.patch);
      for (const listener of subscribers) listener.onPatch?.(push.patch);
    }
  }

  function launch() {
    if (stopped || peer || retry) return;
    const connected = ++generation;
    generationToken = Symbol('engine-link');
    function closed() {
      if (generation !== connected) return;
      generation++;
      peer = undefined;
      identified = false;
      versionedPushes = false;
      failPending("Engine disconnected");
      retry = setTimeout(() => { retry = undefined; launch(); }, opts.retryMs ?? 500);
      setUp(false);
      invalidateOwnerLink();
    }
    try {
      const transport = connect({
        line: line => { if (generation === connected) receive(line); },
        closed,
      });
      if (generation === connected) peer = transport;
      else transport.close();
    } catch { closed(); }
  }

  function dispatch<T>(op: EngineOperation | "ping", params: object = {}, {
    versioned = false, traceparent, audience, needsRex = true, timeoutMs, onProgress,
  }: RequestOptions & { versioned?: boolean; needsRex?: boolean; audience?: "app" } = {}): Promise<T> {
    const input = peer;
    if (!(needsRex ? up : identified) || !input) return Promise.reject(unavailable());
    const id = next++;
    const message = versioned ? { id, op, version: ENGINE_PROTOCOL_VERSION, params, traceparent, audience } : { ...params, id, op };
    const line = JSON.stringify(message) + "\n";
    // The launch worker reports its outcome just after its execution deadline.
    const provisioning = op === "effort.create" || op === "effort.init" || op === "project.lead.open";
    const timeout = timeoutMs ?? (provisioning ? PROVISIONING_REPLY_TIMEOUT_MS
      : versioned && (op === "burst.create" || isCallerBurstCreate(op)) ? BURST_REPLY_TIMEOUT_MS : opts.timeoutMs ?? 30_000);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new EngineError("timeout_after_dispatch", `rex-effort serve: no answer to ${op}`));
      }, timeout);
      pending.set(id, { operation: op, versioned, needsRex, resolve: resolve as (v: unknown) => void, reject, timer, onProgress });
      try { input.write(line); } catch (cause) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new EngineError("disconnected_after_dispatch", "Write failed", { cause }));
      }
    });
  }

  async function waitForReady(op: EngineOperation, signal: AbortSignal) {
    if (signal.aborted) throw cancelled();
    if (ready(op) && peer) return;
    let unsubscribe: (() => void) | undefined;
    try {
      await untilDispatch(new Promise<void>(resolve => {
        unsubscribe = client.subscribe({ onConnectionState: () => { if (ready(op)) resolve(); } });
      }), signal);
    } finally { unsubscribe?.(); }
  }

  function probeFor(scope: "rex" | "host") {
    const needsRex = scope === "rex";
    const probe = negotiation[scope] ??= dispatch<Negotiated>("ping", {}, { needsRex }).catch(error => {
      if (negotiation[scope] === probe) negotiation[scope] = undefined;
      throw error instanceof EngineError && error.code === "unsupported_version" ? error : unavailable(error);
    });
    return probe;
  }

  function snapshot<K extends EngineOperation>(op: K, params: EngineParams<K>): WireObject {
    let payload: WireObject;
    try { payload = JSON.parse(JSON.stringify(params)); }
    catch (cause) { throw new EngineError("invalid_request", "Expected JSON parameters", { cause }); }
    validate(op, payload);
    return payload;
  }

  async function send<K extends EngineOperation>(
    op: K, payload: WireObject, signal?: AbortSignal, options: RequestOptions = {},
    recovery?: { versioned: boolean; deadline: number; confirm?: () => boolean | Promise<boolean> },
    assertCurrent?: () => void,
  ): Promise<EngineResult<K>> {
    const { traceparent, timeoutMs, onProgress } = options;
    assertCurrent?.();
    if (!ready(op) || !peer) throw unavailable();
    const needsRex = engineOperationNeedsRex(op);
    const scope = needsRex ? "rex" : "host";
    const probe = probeFor(scope);
    const capability = await untilDispatch(probe, signal);
    if (signal?.aborted) throw cancelled();
    if (negotiation[scope] !== probe || !ready(op)) throw unavailable();
    const versioned = capability.version === ENGINE_PROTOCOL_VERSION;
    if (recovery && recovery.versioned !== versioned) throw new EngineError("unsupported_version", "The original recovery dialect is unavailable.");
    if ((op === "upkeep.preview" || op === "upkeep.apply") && payload.finishedOnly === true
      && !(versioned && capability.upkeepFinishedOnly && capability.operations.includes(op)))
      throw new EngineError("unsupported_operation", "The owner does not support guarded Finished retirement", {
        ownerImplementation: capability.implementation, operation: op, noFallback: true,
      });
    if (!(versioned ? capability.operations.includes(op) : legacyOperations.some(name => name === op)))
      throw new EngineError("unsupported_operation", "Unsupported engine operation", { ownerImplementation: capability.implementation, operation: op });
    if (recovery?.confirm) {
      await untilDispatch(Promise.resolve().then(recovery.confirm), signal);
      if (signal?.aborted) throw cancelled();
      if (negotiation[scope] !== probe || !ready(op)) throw unavailable();
    }

    const remaining = recovery && recovery.deadline - performance.now();
    if (remaining !== undefined && remaining <= 0) throw cancelled();
    assertCurrent?.();
    if (!recovery) rememberReceiptInput(op, payload);
    let progress: LaunchProgress | undefined;
    try {
      let params = payload;
      if (op === "board.details") {
        const { includeBlockStatus, ...base } = payload;
        params = versioned && capability.boardBlockStatus ? { ...base, includeBlockStatus: includeBlockStatus ?? true } : base;
      }
      return await dispatch<EngineResult<K>>(op, params, {
        versioned, traceparent: versioned && capability.traceContext ? traceparent : undefined, needsRex,
        audience: versioned && opts.audience && capability.audiences.includes(opts.audience) ? opts.audience : undefined,
        timeoutMs: remaining ?? timeoutMs,
        onProgress(update) {
          progress = { ...update };
          onProgress?.(update);
        },
      });
    } catch (error) {
      if (recovery) throw error;
      throw recoverableError(error, op, payload, async (nextOp, nextParams, next, confirm) => {
        const budget = next.timeoutMs ?? 10_000;
        const deadline = performance.now() + budget;
        const limits = [lifetime.signal, AbortSignal.timeout(budget)];
        if (next.signal) limits.push(next.signal);
        const signal = AbortSignal.any(limits);
        await waitForReady(nextOp, signal);
        return send(nextOp, nextParams, signal, { traceparent }, { versioned, deadline, confirm }, assertCurrent);
      }, progress);
    }
  }

  const client: Client = {
    start: launch,
    up: () => up,
    connectionState: () => state,
    async ownerLink(signal?: AbortSignal) {
      if (signal?.aborted) throw cancelled();
      if (!peer || !identified) {
        const deadline = AbortSignal.timeout(3_000);
        await waitForReady("terminal.history", AbortSignal.any([deadline, lifetime.signal, ...(signal ? [signal] : [])]));
      }
      const at = generationToken;
      const assertCurrent = () => {
        if (generationToken !== at || !peer || !identified)
          throw new EngineError("unavailable_before_dispatch", "The selected owner link changed.");
      };
      const capability = await untilDispatch(probeFor("host"), signal);
      assertCurrent();
      return {
        runtime: "typescript", generation: at, version: capability.version, implementation: capability.implementation,
        operations: Object.freeze(capability.version === 0 ? [...legacyOperations] : [...capability.operations] as string[]),
        assertCurrent,
        onDisconnect(listener) {
          assertCurrent();
          disconnectListeners.add(listener);
          return () => disconnectListeners.delete(listener);
        },
        subscribeTranscript(observer) {
          assertCurrent();
          const entry = { ...observer };
          transcriptObservers.add(entry);
          return () => transcriptObservers.delete(entry);
        },
        requestEngine: (op, params, signal, options) =>
          send(op, snapshot(op, params), signal, options, undefined, assertCurrent),
      };
    },
    subscribe(listener: Subscription) {
      const entry = { ...listener };
      if (!stopped) subscribers.add(entry);
      return () => { subscribers.delete(entry); };
    },
    ready,
    createEffort: (params, signal, options) => client.requestEngine("effort.create", params, signal, options),
    registerEffort: (params, signal, options) => client.requestEngine("effort.init", params, signal, options),
    inspectEffortProject: (params, signal, options) => client.requestEngine("effort.project.inspect", params, signal, options),
    assignEffortProject: (params, signal, options) => client.requestEngine("effort.project.assign", params, signal, options),
    inspectProject: (params, signal, options) => client.requestEngine("project.inspect", params, signal, options),
    openProjectLead: (params, signal, options) => client.requestEngine("project.lead.open", params, signal, options),
    lookupProvisioning: (params, signal, options) => client.requestEngine("provisioning.lookup", params, signal, options),
    resumeProvisioning: (params, signal, options) => client.requestEngine("provisioning.resume", params, signal, options),
    async requestEngine<K extends EngineOperation>(
      op: K, params: EngineParams<K>, signal?: AbortSignal, options?: RequestOptions,
    ): Promise<EngineResult<K>> {
      if (signal?.aborted) throw cancelled();
      // Snapshot before discovery. Validate the exact payload a peer will see.
      return send(op, snapshot(op, params), signal, options);
    },
    stop() {
      stopped = true;
      lifetime.abort();
      invalidateOwnerLink();
      generation++;
      clearTimeout(retry);
      const previous = peer;
      peer = undefined;
      identified = false;
      failPending("Client stopped");
      setUp(false);
      subscribers.clear();
      previous?.close();
    },
  };
  return client;
}

/** Local private-socket edits. No implicit fallback or automatic mutation retry. */
export function configuration(client: Client) {
  return {
    set: (params: EngineParams<"settings.set">, signal?: AbortSignal) =>
      client.requestEngine("settings.set", params, signal),
    patch: (params: EngineParams<"settings.patch">, signal?: AbortSignal) =>
      client.requestEngine("settings.patch", params, signal),
    unset: (params: EngineParams<"settings.unset">, signal?: AbortSignal) =>
      client.requestEngine("settings.unset", params, signal),
    updateProject: (params: EngineParams<"project.config.update">, signal?: AbortSignal) =>
      client.requestEngine("project.config.update", params, signal),
    readPrompt: (params: EngineParams<"prompt.read">, signal?: AbortSignal) =>
      client.requestEngine("prompt.read", params, signal),
    writePrompt: (params: EngineParams<"prompt.write">, signal?: AbortSignal) =>
      client.requestEngine("prompt.write", params, signal),
    appendNote: (params: EngineParams<"notes.append">, signal?: AbortSignal) =>
      client.requestEngine("notes.append", params, signal),
  };
}
