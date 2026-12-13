import { randomUUID } from "node:crypto";
import { DIRECT_BURST_ENV } from "../shared/engineProtocol.ts";
import type { BurstCreateReceipt } from "../shared/effort.ts";
import type { Bag } from "./core.ts";
import { requestLocalOperation } from "./operationClient.ts";

/** The app-compatible CLI subset shares host approval and placement semantics. Other invocations run locally. */
export async function tryHostBurst(a: Bag, cfg: Bag): Promise<BurstCreateReceipt | undefined> {
  if (process.env[DIRECT_BURST_ENV] === "1") return; // A bridge fallback stays local even if its socket reconnects.
  if (!a.approved || (!a.after && !a.from_orchestrator) || process.env.REX_BLOCK || a.request_id
    || (a.after && (a.from_orchestrator || a.repo || a.dir || (a.base && a.base !== "HEAD"))) || !a.prompt
    || ["agent", "model", "level", "until", "branch", "brief", "replace", "move_to", "fork", "as", "in", "shared",
      "holds", "from_last_commit", "ask_writer"].some(key => a[key]) || a.owns?.length) return;
  const requestId = randomUUID();
  const { profile, repo, dir, base, name, parent, after, skill, without_skill, prompt } = a;
  try {
    const response = await requestLocalOperation(cfg, "burst.create", {
      effort: cfg.name, requestId, profile, repo, dir, base: after ? undefined : base, name, parent, after, task: prompt, skills: skill, without: without_skill,
    });
    return response?.result;
  } catch (error) {
    throw Error((error instanceof Error ? error.message : String(error)) + ". Burst request " + requestId + ".", { cause: error });
  }
}
