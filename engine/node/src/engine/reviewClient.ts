import { BURST_WORKER_TIMEOUT_MS } from "../shared/engineProtocol.ts";
import type { ReviewRequest } from "../shared/reviewActions.ts";
import type { Bag } from "./core.ts";
import { requestLocalOperation } from "./operationClient.ts";
import { deferExpectation, queueCommand, queuedExpectation } from "./queue.ts";
import { executeReview } from "./reviewCommands.ts";
import { localReviewCaller, verdictExpectation } from "./verdicts.ts";

export function reviewTimeout(op: string): number {
  return op === "queue.start" ? BURST_WORKER_TIMEOUT_MS + 5000 : 30_000;
}

async function submit(cfg: Bag, request: ReviewRequest): Promise<string> {
  const hosted = await requestLocalOperation(cfg, request.op, request.params, undefined, { timeoutMs: reviewTimeout(request.op) });
  return hosted ? hosted.result : executeReview(cfg, request);
}

export async function cliVerdict(cfg: Bag, cmd: "accept" | "reject", spec: string, text: string): Promise<string> {
  const params = { effort: cfg.name, text, ...localReviewCaller(), ...verdictExpectation(cfg, cmd, spec, text) };
  return submit(cfg, { op: cmd === "accept" ? "verdict.accept" : "verdict.reject", params });
}

export async function cliQueue(cfg: Bag, a: Bag): Promise<string> {
  // Detached standalone automation owns an exact claim and must never be reinterpreted as a manual start.
  if (!cfg._path || !a.op || !a.name || (a.op === "start" && process.env.REX_EFFORT_QUEUE_CLAIM) ||
    (a.op === "defer" && !a.after) || (a.op === "move" && (a.position == null || Number(a.position) < 1))) return queueCommand(cfg, a);
  const common = { effort: cfg.name, ...localReviewCaller() };
  if (a.op === "defer") {
    return submit(cfg, { op: "queue.defer", params: { ...common, ...deferExpectation(cfg, a.name), after: a.after, preserve: a.preserve_work } });
  }
  const params = { ...common, name: a.name, ...queuedExpectation(cfg, a.name) };
  if (a.op === "start" || a.op === "cancel") return submit(cfg, { op: a.op === "start" ? "queue.start" : "queue.cancel", params });
  return submit(cfg, { op: "queue.move", params: { ...params, position: Number(a.position), json: a.json } });
}
