import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { adoptAudience, audienceData } from "./audience.ts";
import { EngineError, engineRejection, type EngineOperation, type EngineParams, type EngineResult } from "../shared/engineProtocol.ts";
import { Admission, busy, WAIT_SHARE, type Slot } from "./admission.ts";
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
type Job = { kind: typeof kind; entry: string; op: EngineOperation; params: object; deadline: number; audience?: "app" };
type Reply = { result: unknown } | { error: string; code?: unknown };
type Running = { stopped: Promise<void>; stop: () => void; end: () => Promise<number> };
const running = new Set<Running>();
/**
 * Every pool queues: a command that finds its pool full waits its turn instead of failing, because agents and the
 * orchestrator run commands side by side and a refusal is a hard failure for them. A slot is held from start until the
 * command replies or misses its deadline.
 */
const pools = Object.fromEntries(Object.entries(capacity).map(([pool, slots]) =>
  [pool, new Admission("running commands", slots)])) as Record<Pool, Admission>;
/** The last command of each in-order lane: a command named into a lane starts once the one before it has settled. */
const lanes = new Map<string, Promise<unknown>>();
/** How long a worker that has replied may take to exit on its own before the host ends it. */
export const replyExitGraceMs = 1000;
/** How long a worker told to stop at its deadline may clean up (a harness switch rolls back for up to 10 s). */
export const deadlineExitGraceMs = 20_000;
let stopping = false;
const stopped = () => new EngineError("operation_failed", "The engine stopped before starting the command.");

/** The daemon chooses the entry module and owns the worker until its effects and cleanup finish. */
export function runWorkflowInWorker<K extends EngineOperation, Result = EngineResult<K>>(
  entry: URL, op: K, params: EngineParams<K>, options?: {
    timeoutMs?: number; signal?: AbortSignal; pool?: Pool; workerEntry?: URL;
    /** Answers at once instead of waiting when the pool is full. */
    onBusy?: () => Result; env?: NodeJS.ProcessEnv;
    /** Commands with the same lane run one at a time, in the order they arrived, so the last edit is the one kept. */
    lane?: string;
  },
): Promise<Result> {
  const { timeoutMs = 25_000, signal, pool = "workflow", lane } = options ?? {};
  // The command's deadline counts from its arrival, so a command that waited too long behind others fails instead of
  // running after its caller has given up on it.
  const arrived = Date.now();
  const deadline = arrived + timeoutMs;
  // Read now: a queued command starts from another command's completion, outside this request.
  const who = audienceData();
  const waitUntil = arrived + timeoutMs * WAIT_SHARE;
  if (!workflowModules.has(entry.href)) return Promise.reject(new EngineError("operation_failed", "Unknown workflow worker entry."));
  if (signal?.aborted) return Promise.reject(new EngineError("operation_failed", "The command was cancelled before it started."));
  const start = (): Promise<Result> => {
    if (stopping) return Promise.reject(stopped());
    // A free slot starts the worker in this turn, so a host stopping right after it is called still waits for it.
    const slot = pools[pool].tryAcquire();
    if (slot) return startWorker<Result>(slot, entry, op, params, deadline, who, options);
    if (options?.onBusy) return Promise.resolve(options.onBusy());
    return pools[pool].acquire({ waitUntil, signal }).then(slot => startWorker<Result>(slot, entry, op, params, deadline, who, options));
  };
  if (!lane) return start();
  const run = (lanes.get(lane) ?? Promise.resolve()).then(() => {
    if (Date.now() >= waitUntil) throw busy("The engine is busy running commands: earlier edits were still being saved. This one did not start. Try again.");
    return start();
  });
  const tail = run.then(() => undefined, () => undefined);
  lanes.set(lane, tail);
  void tail.then(() => { if (lanes.get(lane) === tail) lanes.delete(lane); });
  return run;
}

function startWorker<Result>(slot: Slot, entry: URL, op: EngineOperation, params: object, deadline: number, who: { audience?: "app" }, options?: {
  signal?: AbortSignal; workerEntry?: URL; env?: NodeJS.ProcessEnv;
}): Promise<Result> {
  const { signal, workerEntry = new URL(import.meta.url) } = options ?? {};
  const timeoutMs = deadline - Date.now();
  if (stopping || signal?.aborted || timeoutMs <= 0) {
    slot.release();
    return Promise.reject(stopping ? stopped() : signal?.aborted
      ? new EngineError("operation_failed", "The command was cancelled before it started.")
      : busy("The engine is busy running commands: this command waited past its deadline. It did not start. Try again."));
  }
  const job: Job = { kind, entry: entry.href, op, params, deadline, ...who };
  let worker: Worker;
  try { worker = new Worker(workerEntry, { workerData: job, execArgv: [], env: options?.env ?? workflowEnvironment() }); }
  catch (error) { slot.release(); return Promise.reject(error); }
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
    const work: Running = { stop, end: () => worker.terminate(), stopped: new Promise(done => worker.once("exit", () => done())) };
    running.add(work);
    // Once the operation replies or misses its deadline it frees its pool slot. A handle it left open must not keep the
    // worker alive: the host ends it if it has not exited after a grace, longer at the deadline so a stopped operation
    // can finish its cleanup.
    let released = false;
    const release = (graceMs = replyExitGraceMs) => {
      if (released) return;
      released = true;
      setTimeout(() => void worker.terminate(), graceMs).unref();
      slot.release();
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
      slot.release();
      reject(new EngineError("operation_failed", "The host lost the command worker before confirming its result."));
    });
  });
}

/**
 * A host that times out draining keeps its lease until process exit. It still ends the workers that did not stop, so
 * that they cannot keep the process, and with it the lease, alive after the host has stopped serving.
 */
export async function stopWorkflowWorkers(drainMs = 10_000): Promise<boolean> {
  stopping = true;
  for (const admission of Object.values(pools)) admission.close(stopped);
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
  adoptAudience(job);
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
