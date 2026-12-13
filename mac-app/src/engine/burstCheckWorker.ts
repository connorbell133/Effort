import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import type { SkillCheck } from "../shared/effort.ts";
import { checkDependentPlacement, type EngineParams } from "../shared/engineProtocol.ts";
import { burstCheck } from "./burstCheck.ts";
import { loadConfig } from "./core.ts";

type Params = EngineParams<"burst.check">;
type Reply = { result: SkillCheck } | { error: string };

// Each check can make blocking Git and Rex reads. Bound the workers so one client cannot occupy the daemon.
let active = 0;
export function checkBurstInWorker(params: Params): Promise<SkillCheck> {
  if (active >= 4) return Promise.reject(Error("The engine is busy checking bursts. Try again."));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: params, execArgv: [] });
    active++;
    worker.once("message", (reply: Reply) => {
      if ("error" in reply) reject(Error(reply.error));
      else resolve(reply.result);
    });
    worker.once("error", reject);
    worker.once("exit", () => {
      active--;
      reject(Error("The engine's burst check worker exited before replying."));
    });
    worker.unref();
  });
}

if (!isMainThread) {
  const { effort, profile, name, repo, dir, base, after, skills, without }: Params = workerData;
  try {
    checkDependentPlacement({ after, repo, dir, base });
    const result = await burstCheck(loadConfig(effort, { allowPath: false }), {
      profile, name, repo, dir, base, after, skill: skills, without_skill: without,
      approved: true, from_orchestrator: !after,
    });
    parentPort!.postMessage({ result } satisfies Reply);
  } catch (error) {
    parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies Reply);
  }
}
