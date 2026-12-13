import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import type { BurstCreateReceipt } from "../shared/effort.ts";
import { BURST_WORKER_TIMEOUT_MS, EngineError, engineRejection } from "../shared/engineProtocol.ts";
import { burstFingerprint, submitBurst, type BurstSubmission } from "./burstReceipts.ts";
import { withCommandDeadline } from "./commandDeadline.ts";

type Reply = { result: BurstCreateReceipt } | { error: string; code?: string };
type Work = { params: BurstSubmission; deadline: number };
const running = new Map<string, { fingerprint: string; result: Promise<BurstCreateReceipt> }>();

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
  if (running.size >= 2) return Promise.reject(Error("The engine is busy starting bursts. Try again."));
  const timeoutMs = BURST_WORKER_TIMEOUT_MS;
  const work: Work = { params, deadline: Date.now() + timeoutMs };
  let worker: Worker;
  try { worker = new Worker(new URL(import.meta.url), { workerData: work, execArgv: [] }); }
  catch (error) { return Promise.reject(error); }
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
  running.set(requestId, { fingerprint, result });
  return result;
}

if (!isMainThread) {
  const { params, deadline }: Work = workerData;
  try {
    const signal = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
    const result = await withCommandDeadline(deadline, () => submitBurst(params, signal));
    parentPort!.postMessage({ result } satisfies Reply);
  } catch (err) {
    parentPort!.postMessage({
      error: err instanceof Error ? err.message : String(err),
      ...(err instanceof EngineError ? { code: err.code } : {}),
    } satisfies Reply);
  }
}
