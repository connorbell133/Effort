import type { ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import { createInterface } from "node:readline";
import { traceOperation } from "./telemetry.ts";
import type { Patch } from "../shared/effort.ts";
import {
  BURST_WORKER_TIMEOUT_MS, ENGINE_PROTOCOL_VERSION, EngineError, engineCapabilities, engineOperationNeedsRex, engineRecord, engineRejection, rexEvent, validateEngineRequest,
  type EngineOperation, type EngineParams, type EngineResult, type RexEvent,
} from "../shared/engineProtocol.ts";

export type { RexEvent } from "../shared/engineProtocol.ts";

type Negotiated = { version: typeof ENGINE_PROTOCOL_VERSION; operations: readonly unknown[]; traceContext: boolean } | { version: 0 };
const legacyOperations: ReadonlySet<EngineOperation> = new Set([
  "portfolio", "board", "archived", "handoff", "screen", "call", "block", "poll", "linear-credential-changed",
]);

function negotiate(reply: unknown): Negotiated {
  if (!engineRecord(reply) || reply.runtime !== "typescript")
    throw new EngineError("unavailable_before_dispatch", "The TypeScript engine did not identify itself");
  if (!Object.hasOwn(reply, "protocol")) return { version: 0 };
  const capability = reply.protocol;
  if (!engineRecord(capability) || capability.version !== ENGINE_PROTOCOL_VERSION
    || !Array.isArray(capability.operations) || !capability.operations.every(op => typeof op === "string"))
    throw new EngineError("unsupported_version", "Unsupported engine capabilities");
  return { version: ENGINE_PROTOCOL_VERSION, operations: capability.operations, traceContext: capability.traceContext === "w3c" };
}

export function canUseLegacyPath(error: unknown): boolean {
  return error instanceof EngineError && !error.afterDispatch
    && ["unsupported_operation", "unsupported_version", "unavailable_before_dispatch"].includes(error.code);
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

/**
 * Requests, answers and Rex events as JSON lines over a serve child or Unix socket.
 * Reconnect after close. Local operations that do not require Rex can use an identified TypeScript service.
 */
type Peer = ChildProcess | Socket;

export function serveLink(opts: {
  start: () => Peer | Promise<Peer>;
  onEvent: (e: RexEvent) => void;
  engine?: string;
  onPatch?: (p: Patch) => void;
  onState: (up: boolean) => void;
  retryMs?: number;
  timeoutMs?: number;
}) {
  let child: Peer | null = null;
  let connecting = false;
  const writer = () => child && ("stdin" in child ? child.stdin : child);
  let up = false;
  let identified = false;
  let stopped = false;
  let next = 1;
  // The host probe survives Rex loss. Keep Rex-dependent discovery on its own probe so it still fails immediately.
  const negotiation: Record<"rex" | "host", Promise<Negotiated> | undefined> = { rex: undefined, host: undefined };
  const pending = new Map<number, {
    versioned: boolean;
    needsRex: boolean;
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
    timer: NodeJS.Timeout;
  }>();
  const ready = (op: EngineOperation) => engineOperationNeedsRex(op) ? up : identified;
  const setUp = (v: boolean) => {
    if (v !== up) opts.onState((up = v));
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
  const retry = () => { if (!stopped) setTimeout(launch, opts.retryMs ?? 500); };
  const launch = () => {
    if (stopped || child || connecting) return;
    const peer = opts.start();
    if (peer instanceof Promise) {
      connecting = true;
      peer.then(attach, retry).finally(() => { connecting = false; });
    } else attach(peer);
  };
  const attach = (c: Peer) => {
    if (stopped) {
      if ("stdin" in c) c.stdin?.end();
      else c.destroy();
      return;
    }
    child = c;
    c.on("error", () => {}); // not installed or not runnable: "close" follows, and the retry
    if ("stdin" in c) c.stdin?.on("error", () => {}); // it died mid-write: "close" says so
    createInterface({ input: "stdout" in c ? c.stdout! : c }).on("error", () => {}).on("line", (line) => {
      if (stopped || child !== c) return;
      let m: unknown;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (!engineRecord(m)) return;
      if (m.link === "up" || m.link === "down") {
        const matching = !opts.engine || m.engine === opts.engine;
        identified = matching && m.engine === "typescript";
        const rexUp = matching && m.link === "up";
        if (!rexUp) failPending("Rex link down", identified);
        setUp(rexUp);
      } else if (rexEvent(m.event) && (!opts.engine || up)) opts.onEvent(m.event);
      else if (engineRecord(m.patch) && (!opts.engine || up)) opts.onPatch?.(m.patch as Patch);
      else if (typeof m.id === "number") {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        clearTimeout(p.timer);
        if (p.versioned && (m.version !== ENGINE_PROTOCOL_VERSION || (!("error" in m) && !("result" in m))))
          p.reject(new EngineError("disconnected_after_dispatch", "Invalid engine response after dispatch"));
        else if ("error" in m) {
          const code = engineRejection(m.code);
          // A busy owner never started the command.
          p.reject(new EngineError(code, String(m.error), { afterDispatch: code !== "busy" }));
        }
        else p.resolve(m.result ?? null);
      }
    });
    c.on("close", () => {
      if (child !== c) return;
      child = null;
      identified = false;
      setUp(false);
      failPending("rex-effort serve exited");
      retry();
    });
  };
  const unavailable = (cause?: unknown) => new EngineError("unavailable_before_dispatch",
    opts.engine ? "TypeScript engine is disconnected" : "rex-effort serve is not up", { cause });

  function dispatch<T>(op: string, params: object = {}, {
    versioned = false, traceparent, needsRex = true, timeoutMs,
  }: { versioned?: boolean; traceparent?: string; needsRex?: boolean; timeoutMs?: number } = {}): Promise<T> {
    const input = writer();
    if (!(needsRex ? up : identified) || !input?.writable) return Promise.reject(unavailable());
    const id = next++;
    const message = versioned ? { id, op, version: ENGINE_PROTOCOL_VERSION, params, traceparent } : { ...params, id, op };
    const line = JSON.stringify(message) + "\n";
    // The launch worker reports its outcome just after its execution deadline.
    const timeout = timeoutMs ?? (versioned && op === "burst.create" ? BURST_WORKER_TIMEOUT_MS + 5_000 : opts.timeoutMs ?? 30_000);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new EngineError("timeout_after_dispatch", `rex-effort serve: no answer to ${op}`));
      }, timeout);
      pending.set(id, { versioned, needsRex, resolve: resolve as (v: unknown) => void, reject, timer });
      input.write(line);
    });
  }

  return {
    start: launch,
    up: () => up,
    ready,
    pid: () => child && "pid" in child ? child.pid : undefined,
    request: <T>(op: string, params?: object) => dispatch<T>(op, params),
    requestEngine<K extends EngineOperation>(
      op: K, params: EngineParams<K>, signal?: AbortSignal, options?: { timeoutMs?: number },
    ): Promise<EngineResult<K>> {
      const operation = engineCapabilities.operations.includes(op) ? op : "unknown";
      return traceOperation("client", operation, async ({ traceparent }) => {
        if (signal?.aborted) throw cancelled();
        validateEngineRequest({ version: ENGINE_PROTOCOL_VERSION, id: 1, op, params });
        // Take a snapshot, including skill arrays, before the asynchronous ping runs.
        const payload = structuredClone(params);
        if (!ready(op) || !writer()?.writable) throw unavailable();
        const needsRex = engineOperationNeedsRex(op);
        const scope = needsRex ? "rex" : "host";
        const probe = negotiation[scope] ??= dispatch<unknown>("ping", {}, { needsRex }).then(negotiate).catch(error => {
          if (negotiation[scope] === probe) negotiation[scope] = undefined;
          throw error instanceof EngineError && error.code === "unsupported_version" ? error : unavailable(error);
        });
        const capability = await untilDispatch(probe, signal);
        if (signal?.aborted) throw cancelled();
        if (negotiation[scope] !== probe || !ready(op)) throw unavailable();
        const versioned = capability.version === ENGINE_PROTOCOL_VERSION;
        if (!(versioned ? capability.operations.includes(op) : legacyOperations.has(op)))
          throw new EngineError("unsupported_operation", "Unsupported engine operation");
        // The caller can cancel before this write. Once dispatched, preserve the response or report uncertainty.
        return dispatch<EngineResult<K>>(op, payload, {
          versioned, traceparent: versioned && capability.traceContext ? traceparent : undefined, needsRex, timeoutMs: options?.timeoutMs,
        });
      });
    },
    /** Quit: its stdin closes, and serve exits with its Rex link child. */
    stop() {
      stopped = true;
      identified = false;
      setUp(false);
      failPending("rex-effort serve stopped");
      if (child && !("stdin" in child)) child.destroy();
      else child?.stdin?.end();
    },
  };
}
