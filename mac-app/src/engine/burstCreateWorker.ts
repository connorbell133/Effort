import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import type { BurstCreateReceipt } from "../shared/effort.ts";
import { BURST_WORKER_TIMEOUT_MS, EngineError, engineRejection } from "../shared/engineProtocol.ts";
import { burstFingerprint, receiptBeforeAdmissionFailure, submitBurst, type BurstSubmission } from "./burstReceipts.ts";
import { withCommandDeadline } from "./commandDeadline.ts";

type Reply = { result: BurstCreateReceipt } | { error: string; code?: string };
type Work = { params: BurstSubmission; deadline: number };
const running = new Map<string, {
  fingerprint: string;
  result: Promise<BurstCreateReceipt>;
  stopped: Promise<void>;
  cancel: () => void;
}>();

/** On a graceful engine stop, let owned worktrees and setup subprocesses clean themselves up. */
export async function stopBurstWorkers(): Promise<void> {
  const workers = [...running.values()];
  if (!workers.length) return;
  for (const worker of workers) worker.cancel();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      Promise.all(workers.map(worker => worker.stopped)),
      new Promise<void>(resolve => { timer = setTimeout(resolve, 10_000); }),
    ]);
  } finally { clearTimeout(timer); }
}

/** A connection can disappear while its worker is running. The receipt belongs to the host. */
export function createBurstInWorker(params: BurstSubmission): Promise<BurstCreateReceipt> {
  const { requestId, effort } = params;
  const fingerprint = burstFingerprint(params);
  const existing = running.get(requestId);
  if (existing) {
    if (existing.fingerprint !== fingerprint)
      return Promise.reject(new EngineError("invalid_request", "This request ID was already used for different burst settings."));
    return existing.result;
  }
  const admissionFailure = async (message: string): Promise<BurstCreateReceipt> =>
    await receiptBeforeAdmissionFailure(params, fingerprint) ?? { phase: "failed", effort, requestId, message };
  if (running.size >= 2) return admissionFailure("The engine is busy starting bursts. Try again.");
  const timeoutMs = BURST_WORKER_TIMEOUT_MS;
  const work: Work = { params, deadline: Date.now() + timeoutMs };
  let worker: Worker;
  try { worker = new Worker(new URL(import.meta.url), { workerData: work, execArgv: [] }); }
  catch (error) {
    return admissionFailure("Could not start the launch worker: " + (error instanceof Error ? error.message : String(error)));
  }
  const stopped = new Promise<void>(resolve => { worker.once("exit", () => resolve()); });
  const result = new Promise<BurstCreateReceipt>((resolve, reject) => {
    const uncertain = () => resolve({
      phase: "uncertain", effort, requestId,
      message: "The launch worker stopped before confirming the result. Check the Board and Rex before starting another burst.",
    });
    // The worker owns cancellation and cleanup. Do not terminate it while setup may own a process group.
    const timer = setTimeout(uncertain, timeoutMs + 1000);
    timer.unref();
    worker.once("message", (reply: Reply) => {
      if ("error" in reply) reject(new EngineError(engineRejection(reply.code), reply.error));
      else resolve(reply.result);
    });
    worker.once("error", uncertain);
    worker.once("exit", () => {
      clearTimeout(timer);
      running.delete(requestId);
      uncertain();
    });
    worker.unref();
  });
  running.set(requestId, { fingerprint, result, stopped, cancel: () => worker.postMessage("stop") });
  return result;
}

if (!isMainThread) {
  const { params, deadline }: Work = workerData;
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  parentPort!.once("message", stop);
  try {
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(Math.max(0, deadline - Date.now()))]);
    const result = await withCommandDeadline(deadline, () => submitBurst(params, signal));
    parentPort!.postMessage({ result } satisfies Reply);
  } catch (err) {
    parentPort!.postMessage({
      error: err instanceof Error ? err.message : String(err),
      ...(err instanceof EngineError ? { code: err.code } : {}),
    } satisfies Reply);
  } finally { parentPort!.off("message", stop); }
}
