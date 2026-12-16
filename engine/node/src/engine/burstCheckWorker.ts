import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { adoptAudience, audienceData } from "./audience.ts";
import type { SkillCheck } from "../shared/effort.ts";
import { checkDependentPlacement, EngineError, type EngineParams } from "../shared/engineProtocol.ts";
import { burstCheck, type BurstCheckSnapshot } from "./burstCheck.ts";
import { Admission, WAIT_SHARE } from "./admission.ts";
import { withCommandDeadline } from "./commandDeadline.ts";
import { loadConfig } from "./core.ts";
import { loadBurstScope } from "./burstCliScope.ts";
import { loadCallerBurstScope } from "./callerBurst.ts";

type Params = EngineParams<"burst.check" | "burst.cli.check">;
type Work = { params: Params; deadline: number; hosted: boolean; callerAware: boolean; audience?: "app" };
type Reply = { result: SkillCheck } | { error: string; code?: "invalid_request" } | { session: string };

// Each check can make blocking Git and Rex reads. Bound the workers so one client cannot occupy the daemon; checks past
// the bound wait their turn.
const checks = new Admission("checking bursts", 4);
export async function checkBurstInWorker(params: Params, timeoutMs = 25_000,
  capture?: (session: string) => Promise<BurstCheckSnapshot | undefined>, callerAware = false,
): Promise<SkillCheck> {
  const arrived = Date.now();
  // Read before waiting for a slot: the request's audience goes with its own check.
  const who = audienceData();
  const slot = await checks.acquire({ waitUntil: arrived + timeoutMs * WAIT_SHARE });
  // Time spent waiting counts against the check's deadline.
  const left = arrived + timeoutMs - Date.now();
  return new Promise((resolve, reject) => {
    const work: Work = { params, deadline: Date.now() + left, hosted: !!capture, callerAware, ...who };
    let worker: Worker;
    try { worker = new Worker(new URL(import.meta.url), { workerData: work, execArgv: [] }); }
    catch (error) { slot.release(); throw error; }
    // Subprocesses use the same deadline. Give the worker a moment to handle their termination cleanly.
    const timeout = setTimeout(() => {
      reject(Error("The engine's preflight deadline expired."));
      void worker.terminate().catch(() => {});
    }, left + 500);
    timeout.unref();
    worker.on("message", (reply: Reply) => {
      if ("session" in reply && capture) {
        // The worker keeps the direct read path for a Rex link that stopped or could not supply an observation.
        void capture(reply.session).catch(() => undefined).then(snapshot => {
          if (worker.threadId !== -1) worker.postMessage(snapshot);
        });
      } else if ("error" in reply) {
        reject(reply.code ? new EngineError(reply.code, reply.error) : Error(reply.error));
      }
      else if ("result" in reply) resolve(reply.result);
    });
    worker.once("error", reject);
    worker.once("exit", () => {
      clearTimeout(timeout);
      slot.release();
      reject(Error("The engine's burst check worker exited before replying."));
    });
    worker.unref();
  });
}

if (!isMainThread) {
  const { params, deadline, hosted, callerAware }: Work = workerData;
  adoptAudience(workerData);
  try {
    const cli = "options" in params ? params : undefined;
    const { effort } = params;
    const legacy = cli ? undefined : params as EngineParams<"burst.check">;
    if (legacy) checkDependentPlacement(legacy);
    const options = cli?.options ?? {
      ...legacy, skill: legacy?.skills, without_skill: legacy?.without, approved: true, from_orchestrator: !legacy?.after,
    };
    const { after, repo, dir } = options;
    const result = await withCommandDeadline(deadline, async () => {
      const cfg = cli ? (callerAware ? await loadCallerBurstScope(cli) : loadBurstScope(cli))
        : loadConfig(effort, { allowPath: false });
      const snapshot = hosted && (cfg._path || after || !repo && !dir) ? await new Promise<BurstCheckSnapshot | undefined>(resolve => {
        parentPort!.once("message", resolve);
        parentPort!.postMessage({ session: cfg.session } satisfies Reply);
      }) : undefined;
      return burstCheck(cfg, options, snapshot, cli ? { cwd: cli.cwd, block: cli.block ?? "" } : undefined);
    });
    parentPort!.postMessage({ result } satisfies Reply);
  } catch (error) {
    parentPort!.postMessage({
      error: error instanceof Error ? error.message : String(error),
      ...(callerAware && error instanceof EngineError && error.code === "invalid_request" && { code: error.code }),
    } satisfies Reply);
  }
}
