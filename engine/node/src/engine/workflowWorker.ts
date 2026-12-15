import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { EngineError, engineRejection, type EngineOperation, type EngineParams, type EngineResult } from "../shared/engineProtocol.ts";
import { withCommandDeadline } from "./commandDeadline.ts";
import { withProjectResolution } from "./projectConfig.ts";
import { workflowEnvironment } from "./workflowEnvironment.ts";

type WorkflowModule = {
  runWorkflowOperation(op: EngineOperation, params: object, signal: AbortSignal): unknown;
};

// A workflow worker can load only shipped modules. Keep lazy loads so each pool starts only its own dependencies.
const workflowModules = new Map<string, () => Promise<unknown>>([
  [new URL("./advancedOperations.ts", import.meta.url).href, () => import("./advancedOperations.ts")],
  [new URL("./blockDiffOperation.ts", import.meta.url).href, () => import("./blockDiffOperation.ts")],
  [new URL("./burstCliScope.ts", import.meta.url).href, () => import("./burstCliScope.ts")],
  [new URL("./checkoutOperations.ts", import.meta.url).href, () => import("./checkoutOperations.ts")],
  [new URL("./configEdits.ts", import.meta.url).href, () => import("./configEdits.ts")],
  [new URL("./configReads.ts", import.meta.url).href, () => import("./configReads.ts")],
  [new URL("./finishOperations.ts", import.meta.url).href, () => import("./finishOperations.ts")],
  [new URL("./kickoffOperations.ts", import.meta.url).href, () => import("./kickoffOperations.ts")],
  [new URL("./localOperations.ts", import.meta.url).href, () => import("./localOperations.ts")],
  [new URL("./provisioningOperations.ts", import.meta.url).href, () => import("./provisioningOperations.ts")],
  [new URL("./reviewCommands.ts", import.meta.url).href, () => import("./reviewCommands.ts")],
  [new URL("./runWindow.ts", import.meta.url).href, () => import("./runWindow.ts")],
  [new URL("./signalWorkflow.ts", import.meta.url).href, () => import("./signalWorkflow.ts")],
  [new URL("./terminalOperations.ts", import.meta.url).href, () => import("./terminalOperations.ts")],
  [new URL("./upkeepOperation.ts", import.meta.url).href, () => import("./upkeepOperation.ts")],
]);

const kind = "effort-workflow";
const capacity = { workflow: 4, fork: 4, delivery: 2, wait: 8, hook: 8, configuration: 4, provisioning: 2 };
type Pool = keyof typeof capacity;
type Job = { kind: typeof kind; entry: string; op: EngineOperation; params: object; deadline: number };
type Reply = { result: unknown } | { error: string; code?: unknown };
type Running = { pool: Pool; replied: boolean; stopped: Promise<void>; stop: () => void; end: () => Promise<number> };
const running = new Set<Running>();
/**
 * Pools whose commands wait for a free slot instead of failing when the pool is full. Settings saves and the reads
 * that follow them are short, and a person saving a field several times in a row expects every save to land.
 */
const queuedPools: ReadonlySet<Pool> = new Set(["configuration"]);
type Waiter = { pool: Pool; start: () => void; fail: (error: Error) => void };
const waiting: Waiter[] = [];
/** The last command of each in-order lane: a command named into a lane starts once the one before it has settled. */
const lanes = new Map<string, Promise<unknown>>();
/** How long a worker that has replied may take to exit on its own before the host ends it. */
export const replyExitGraceMs = 1000;
/** How long a worker told to stop at its deadline may clean up (a harness switch rolls back for up to 10 s). */
export const deadlineExitGraceMs = 20_000;
let stopping = false;

/** The daemon chooses the entry module and owns the worker until its effects and cleanup finish. */
export function runWorkflowInWorker<K extends EngineOperation, Result = EngineResult<K>>(
  entry: URL, op: K, params: EngineParams<K>, options?: {
    timeoutMs?: number; signal?: AbortSignal; pool?: Pool; workerEntry?: URL;
    onBusy?: () => Result; env?: NodeJS.ProcessEnv;
    /** Commands with the same lane run one at a time, in the order they arrived, so the last edit is the one kept. */
    lane?: string;
  },
): Promise<Result> {
  if (options?.lane) {
    const { lane, ...rest } = options;
    // The command's deadline counts from its arrival, so a save that waited too long behind others fails instead of
    // landing after its caller has given up on it.
    const deadline = Date.now() + (rest.timeoutMs ?? 25_000);
    const run = (lanes.get(lane) ?? Promise.resolve()).then(() => {
      const timeoutMs = deadline - Date.now();
      if (timeoutMs <= 0) throw busy();
      return runWorkflowInWorker(entry, op, params, { ...rest, timeoutMs });
    });
    const tail = run.then(() => undefined, () => undefined);
    lanes.set(lane, tail);
    void tail.then(() => { if (lanes.get(lane) === tail) lanes.delete(lane); });
    return run;
  }
  const { timeoutMs = 25_000, signal, pool = "workflow", workerEntry = new URL(import.meta.url) } = options ?? {};
  if (!workflowModules.has(entry.href)) return Promise.reject(new EngineError("operation_failed", "Unknown workflow worker entry."));
  if (stopping || signal?.aborted) return Promise.reject(new EngineError("operation_failed", "The engine stopped before starting the command."));
  if (full(pool)) {
    if (options?.onBusy) return Promise.resolve(options.onBusy());
    if (!queuedPools.has(pool)) return Promise.reject(busy());
    // The time spent queued counts against the command's deadline, so it never runs after its caller gave up on it.
    const deadline = Date.now() + timeoutMs;
    return new Promise<Result>((started, failed) => {
      // Starting takes the slot at once, before the next queued command checks the pool.
      const waiter: Waiter = {
        pool,
        start: () => {
          settle();
          const left = deadline - Date.now();
          if (left <= 0) return failed(busy());
          try { started(runWorkflowInWorker(entry, op, params, { ...options, timeoutMs: left })); } catch (error) { failed(error); }
        },
        fail: error => { settle(); failed(error); },
      };
      // A queued command that never got a slot fails as busy at its own deadline instead of waiting forever.
      const timeout = setTimeout(() => waiter.fail(busy()), timeoutMs);
      timeout.unref();
      const aborted = () => waiter.fail(new EngineError("operation_failed", "The command was cancelled before it started."));
      signal?.addEventListener("abort", aborted, { once: true });
      const settle = () => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", aborted);
        const at = waiting.indexOf(waiter);
        if (at !== -1) waiting.splice(at, 1);
      };
      waiting.push(waiter);
    });
  }
  const job: Job = { kind, entry: entry.href, op, params, deadline: Date.now() + timeoutMs };
  const worker = new Worker(workerEntry, { workerData: job, execArgv: [], env: options?.env ?? workflowEnvironment() });
  return new Promise((resolve, reject) => {
    const stop = () => { if (worker.threadId !== -1) worker.postMessage("stop"); };
    const timeout = setTimeout(() => {
      // An operation that ignores stop, such as one waiting on a lock, would otherwise hold its slot until shutdown.
      stop();
      release(deadlineExitGraceMs);
      reject(new EngineError("operation_failed", "The host did not confirm the command before its deadline. Check its result before retrying."));
    }, timeoutMs + 1000);
    timeout.unref();
    signal?.addEventListener("abort", stop, { once: true });
    const work: Running = { pool, replied: false, stop, end: () => worker.terminate(), stopped: new Promise(done => worker.once("exit", () => done())) };
    running.add(work);
    // Once the operation replies or misses its deadline it frees its pool slot. A handle it left open must not keep the
    // worker alive: the host ends it if it has not exited after a grace, longer at the deadline so a stopped operation
    // can finish its cleanup.
    const release = (graceMs = replyExitGraceMs) => {
      if (work.replied) return;
      work.replied = true;
      setTimeout(() => void worker.terminate(), graceMs).unref();
      startWaiting(pool);
    };
    worker.once("message", (reply: Reply) => {
      release();
      if ("error" in reply) reject(new EngineError(engineRejection(reply.code), reply.error));
      else resolve(reply.result as Result);
    });
    worker.once("error", reject);
    worker.once("exit", () => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", stop);
      running.delete(work);
      startWaiting(pool);
      reject(new EngineError("operation_failed", "The host lost the command worker before confirming its result."));
    });
  });
}

function busy() {
  return new EngineError("operation_failed", "The engine is busy running commands. Try again.");
}

function full(pool: Pool) {
  return [...running].filter(work => work.pool === pool && !work.replied).length >= capacity[pool];
}

/** Starts queued commands, oldest first, while their pool has a free slot. */
function startWaiting(pool: Pool) {
  for (let next = waiting.find(waiter => waiter.pool === pool); next && !full(pool); next = waiting.find(waiter => waiter.pool === pool)) {
    if (stopping) next.fail(new EngineError("operation_failed", "The engine stopped before starting the command."));
    else next.start();
  }
}

/**
 * A host that times out draining keeps its lease until process exit. It still ends the workers that did not stop, so
 * that they cannot keep the process, and with it the lease, alive after the host has stopped serving.
 */
export async function stopWorkflowWorkers(drainMs = 10_000): Promise<boolean> {
  stopping = true;
  for (const waiter of [...waiting]) waiter.fail(new EngineError("operation_failed", "The engine stopped before starting the command."));
  const workers = [...running];
  if (!workers.length) return true;
  for (const work of workers) work.stop();
  let deadline: NodeJS.Timeout | undefined;
  try {
    const drained = await Promise.race([
      Promise.all(workers.map(work => work.stopped)).then(() => true),
      new Promise<false>(resolve => { deadline = setTimeout(() => resolve(false), drainMs); }),
    ]);
    if (drained) return true;
    // A worker blocked in a synchronous call ends only once that call returns, so the host waits for the ends only briefly.
    const ended = Promise.all([...running].map(work => work.end().catch(() => 0)));
    await Promise.race([ended, new Promise(resolve => { deadline = setTimeout(resolve, 1000); })]);
    return false;
  } finally {
    clearTimeout(deadline);
  }
}

if (!isMainThread && workerData?.kind === kind) {
  const job = workerData as Job;
  const abort = new AbortController();
  const stop = () => abort.abort();
  parentPort!.once("message", stop);
  try {
    const load = workflowModules.get(job.entry);
    if (!load) throw Error("Unknown workflow worker entry.");
    const { runWorkflowOperation } = await load() as WorkflowModule;
    const result = await withCommandDeadline(job.deadline, () => withProjectResolution(() =>
      runWorkflowOperation(job.op, job.params, abort.signal)));
    parentPort!.postMessage({ result } satisfies Reply);
  } catch (error) {
    parentPort!.postMessage({
      error: error instanceof Error ? error.message : String(error),
      code: error instanceof EngineError ? error.code : undefined,
    } satisfies Reply);
  } finally {
    parentPort!.removeListener("message", stop);
  }
}
