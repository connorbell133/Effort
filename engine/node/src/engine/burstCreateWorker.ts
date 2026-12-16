import { randomUUID } from "node:crypto";
import { adoptAudience, audienceData } from "./audience.ts";
import { realpathSync } from "node:fs";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import type { BurstCreateReceipt } from "../shared/effort.ts";
import { BURST_WORKER_TIMEOUT_MS, EngineError, engineRejection } from "../shared/engineProtocol.ts";
import type { ReviewParams } from "../shared/reviewActions.ts";
import { burstFingerprint, receiptBeforeAdmissionFailure, submitBurst, type BurstSubmission } from "./burstReceipts.ts";
import { Admission, WAIT_SHARE, type Slot } from "./admission.ts";
import { withCommandDeadline } from "./commandDeadline.ts";
import { loadConfig, stateDir, type Bag } from "./core.ts";
import { autoQueue, checkQueueStart, finishHostQueueClaim, recoverHostQueue, startQueued, type QueueOwner } from "./queue.ts";
import { workflowEnvironment } from "./workflowEnvironment.ts";

type Work = (
  | { kind: "burst"; params: BurstSubmission; callerAware: boolean }
  | { kind: "queue"; cfg: Bag; name: string; token: string }
  | { kind: "manualQueue"; cfg: Bag; params: ReviewParams<"queue.start">; owner: QueueOwner; token: string }
) & { deadline: number; audience?: "app" };
type BurstReport = NonNullable<import("./launch.ts").BurstCreateContext["report"]>;
type Reply = { result: BurstCreateReceipt | string } | { error: string; code?: string } | { schedule: Bag }
  | { progress: { kind: Parameters<BurstReport>[0]; text: string } };
type Command = "stop" | { starting: string[] };
type RunningWorker = { stopped: Promise<void>; cancel: () => void };

const MAX_MUTATIONS = 2;

/** Created only while serve owns its host lease. Clients do not own workers or durable queue claims. */
export function hostBurstWorkers(onCapacity: () => void, log: (error: unknown) => void) {
  const owner = { scope: realpathSync(stateDir), epoch: randomUUID() };
  const running = new Map<string, RunningWorker & { fingerprint: string; result: Promise<BurstCreateReceipt> }>();
  const launched = new Map<string, RunningWorker>();
  const startupRecovery = new AbortController();
  const settlement = new AbortController();
  let stopping = false;
  const available = () => { if (!stopping) onCapacity(); };
  /**
   * Bursts and queue starts share the mutation slots. A command that finds them taken waits its turn; a freed slot goes
   * to the oldest waiting command before the automatic queue may claim it.
   */
  const mutations = new Admission("starting bursts", MAX_MUTATIONS, undefined, available);
  const slots = () => mutations.free;
  const stoppingError = () => new EngineError("operation_failed", "The engine stopped before starting the command.");
  const track = (worker: Worker): RunningWorker => ({
    stopped: new Promise<void>(resolve => worker.once("exit", () => resolve())),
    cancel: () => { if (worker.threadId !== -1) worker.postMessage("stop" satisfies Command); },
  });

  function startQueue(cfg: Bag, name: string, token: string) {
    // The automatic queue claims at most the free slots, in the same turn, so this takes one of them.
    const slot = mutations.tryAcquire();
    if (!slot) throw Error("No burst slot was free to start the queued burst.");
    const work: Work = { kind: "queue", cfg, name, token, deadline: Date.now() + BURST_WORKER_TIMEOUT_MS };
    let worker: Worker;
    // The caller fails the queue entry on a throw; no worker exists to free the slot, so free it here.
    try {
      worker = new Worker(new URL(import.meta.url), {
        workerData: work, execArgv: [], stdout: true, stderr: true,
        env: { ...process.env, REX_EFFORT_BY: "engine" },
      });
    } catch (error) { slot.release(); throw error; }
    worker.stdout.resume();
    worker.stderr.resume();
    const tracked = track(worker);
    let problem: string | undefined;
    worker.once("message", (reply: Reply) => { if ("error" in reply) problem = reply.error; });
    worker.once("error", error => { problem = error instanceof Error ? error.message : String(error); });
    const stopped = tracked.stopped.then(async () => {
      try {
        await finishHostQueueClaim(cfg, name, token, stopping, problem, settlement.signal);
      } catch (error) {
        if (!settlement.signal.aborted) log(error);
      }
      launched.delete(token);
      slot.release();
    });
    launched.set(token, { ...tracked, stopped });
    worker.unref();
  }

  const schedule = (cfg: Bag, working?: string[]) => stopping ? [] : autoQueue(cfg, startQueue, working, owner, slots());

  /** Manual dispatch shares the automatic queue's capacity, ownership and restart rules. */
  async function manualQueue(params: ReviewParams<"queue.start">): Promise<string> {
    const arrived = Date.now();
    // Read before waiting for a slot: the request's audience goes with its own launch.
    const who = audienceData();
    const check = () => {
      const cfg = loadConfig(params.effort, { allowPath: false });
      if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
      checkQueueStart(cfg, params.name, undefined, params);
      return cfg;
    };
    check();
    const slot = await mutations.acquire({ waitUntil: arrived + BURST_WORKER_TIMEOUT_MS * WAIT_SHARE });
    let cfg: Bag;
    // The queue may have changed while the command waited, and the host may have begun stopping.
    try {
      if (stopping) throw stoppingError();
      cfg = check();
    } catch (error) { slot.release(); throw error; }
    const token = randomUUID();
    const job: Work = { kind: "manualQueue", cfg, params, owner, token, deadline: arrived + BURST_WORKER_TIMEOUT_MS, ...who };
    let worker: Worker;
    try {
      worker = new Worker(new URL(import.meta.url), {
        workerData: job, execArgv: [], stdout: true, stderr: true, env: workflowEnvironment(),
      });
    } catch (error) { slot.release(); throw error; }
    worker.stdout.resume();
    worker.stderr.resume();
    const tracked = track(worker);
    return new Promise<string>((resolve, reject) => {
      let reply: string | Error | undefined;
      worker.once("message", (message: Reply) => {
        if ("result" in message && typeof message.result === "string") reply = message.result;
        else if ("error" in message) reply = new EngineError(engineRejection(message.code), message.error);
      });
      worker.once("error", error => { reply = error instanceof Error ? error : Error(String(error)); });
      const settled = tracked.stopped.then(async () => {
        const uncertainty = "The engine did not confirm the queue start. Check the queue and Rex before retrying.";
        try {
          await finishHostQueueClaim(cfg, params.name, token, stopping || reply === undefined,
            reply instanceof Error ? reply.message : uncertainty, settlement.signal);
        } catch (error) {
          if (!settlement.signal.aborted) log(error);
        } finally {
          launched.delete(token);
          slot.release();
        }
        if (typeof reply === "string") resolve(reply);
        else reject(reply ?? Error(uncertainty));
      });
      launched.set(token, { ...tracked, stopped: settled });
    });
  }

  /** A connection can disappear while its worker is running. The receipt belongs to the host. */
  function create(params: BurstSubmission, report?: BurstReport, callerAware = false): Promise<BurstCreateReceipt> {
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
    // The burst's deadline counts from its arrival. It may spend only part of it waiting, so it starts with enough
    // time to launch and its caller, which waits a little longer than the deadline, still gets the receipt.
    const arrived = Date.now();
    const deadline = arrived + BURST_WORKER_TIMEOUT_MS;
    const who = audienceData();
    let launch: RunningWorker | undefined;
    let admitted!: () => void;
    const waited = new Promise<void>(resolve => { admitted = resolve; });
    const result = mutations.acquire({ waitUntil: arrived + BURST_WORKER_TIMEOUT_MS * WAIT_SHARE }).then(
      slot => { admitted(); return start(slot); },
      (error: unknown) => {
        admitted();
        running.delete(requestId);
        return admissionFailure(error instanceof Error ? error.message : String(error));
      },
    );
    // A command still waiting has no worker to stop: closing the admission fails it.
    running.set(requestId, {
      fingerprint, result,
      stopped: waited.then(() => launch?.stopped),
      cancel: () => launch?.cancel(),
    });
    return result;

    function start(slot: Slot): Promise<BurstCreateReceipt> {
      // The host may have begun stopping between the hand-off and this turn: its drain no longer waits for new work.
      if (stopping) {
        running.delete(requestId);
        slot.release();
        return admissionFailure(stoppingError().message);
      }
      const work: Work = { kind: "burst", params, callerAware, deadline, ...who };
      let worker: Worker;
      try { worker = new Worker(new URL(import.meta.url), { workerData: work, execArgv: [] }); }
      catch (error) {
        running.delete(requestId);
        slot.release();
        return admissionFailure("Could not start the launch worker: " + (error instanceof Error ? error.message : String(error)));
      }
      launch = track(worker);
      return new Promise<BurstCreateReceipt>((resolve, reject) => {
        const uncertain = () => resolve({
          phase: "uncertain", effort, requestId,
          message: "The launch worker stopped before confirming the result. Check the Board and Rex before starting another burst.",
        });
        // The worker owns cancellation and cleanup. Do not terminate it while setup may own a process group.
        const timer = setTimeout(uncertain, deadline - Date.now() + 1000);
        timer.unref();
        worker.on("message", (reply: Reply) => {
          if ("schedule" in reply) {
            let starting: string[] = [];
            try { starting = schedule(reply.schedule); } catch (error) { log(error); }
            worker.postMessage({ starting } satisfies Command);
          } else if ("progress" in reply) report?.(reply.progress.kind, reply.progress.text);
          else if ("error" in reply) reject(new EngineError(engineRejection(reply.code), reply.error));
          else if (typeof reply.result !== "string") resolve(reply.result);
        });
        worker.once("error", uncertain);
        worker.once("exit", () => {
          clearTimeout(timer);
          running.delete(requestId);
          uncertain();
          slot.release();
        });
        worker.unref();
      });
    }
  }

  /** Stop admissions before taking the snapshot and let workers clean up owned setup subprocesses. */
  async function stop(): Promise<boolean> {
    stopping = true;
    mutations.close(stoppingError);
    startupRecovery.abort();
    const workers = [...running.values(), ...launched.values()];
    if (!workers.length) return true;
    for (const worker of workers) worker.cancel();
    let timer: NodeJS.Timeout | undefined;
    try {
      const drained = await Promise.race([
        Promise.all(workers.map(worker => worker.stopped)).then(() => true),
        new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 10_000); }),
      ]);
      if (!drained) settlement.abort();
      return drained;
    } finally { clearTimeout(timer); }
  }

  function recover(cfg: Bag) {
    void recoverHostQueue(cfg, owner, startupRecovery.signal).catch(error => {
      if (!startupRecovery.signal.aborted) log(error);
    });
  }
  return { create, schedule, manualQueue, recover, stop };
}

if (!isMainThread) {
  const work: Work = workerData;
  adoptAudience(work);
  const port = parentPort!;
  const cancel = new AbortController();
  const stop = (command: Command) => { if (command === "stop") cancel.abort(); };
  port.on("message", stop);
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(Math.max(0, work.deadline - Date.now()))]);
  const scheduleQueue = (cfg: Bag): Promise<string[]> => new Promise(resolve => {
    if (signal.aborted) { resolve([]); return; }
    const finish = (starting: string[]) => {
      port.off("message", answer);
      signal.removeEventListener("abort", aborted);
      resolve(starting);
    };
    const answer = (command: Command) => { if (command !== "stop") finish(command.starting); };
    const aborted = () => finish([]);
    port.on("message", answer);
    signal.addEventListener("abort", aborted, { once: true });
    port.postMessage({ schedule: cfg } satisfies Reply);
  });
  try {
    await withCommandDeadline(work.deadline, async () => {
      if (work.kind === "queue") await startQueued(work.cfg, work.name, work.token, signal);
      else if (work.kind === "manualQueue") {
        const result = await startQueued(work.cfg, work.params.name, undefined, signal, { ...work.params, owner: work.owner, claimToken: work.token });
        port.postMessage({ result } satisfies Reply);
      }
      else {
        const report: BurstReport | undefined = "options" in work.params
          ? (kind, text) => port.postMessage({ progress: { kind, text } } satisfies Reply) : undefined;
        port.postMessage({ result: await submitBurst(work.params, signal, scheduleQueue, report, work.callerAware) } satisfies Reply);
      }
    });
  } catch (err) {
    port.postMessage({
      error: err instanceof Error ? err.message : String(err),
      ...(err instanceof EngineError ? { code: err.code } : {}),
    } satisfies Reply);
  } finally { port.off("message", stop); }
}
