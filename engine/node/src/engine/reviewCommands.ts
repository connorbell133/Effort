import { isReviewOperation, type ReviewRequest } from "../shared/reviewActions.ts";
import { loadConfig, type Bag } from "./core.ts";
import { queueCommand, startStandaloneQueueWhenReady } from "./queue.ts";
import { verdictCommand } from "./verdicts.ts";

export async function executeReview(cfg: Bag, request: ReviewRequest, signal?: AbortSignal): Promise<string> {
  const { op, params } = request;
  signal?.throwIfAborted();
  switch (op) {
    case "verdict.accept":
    case "verdict.reject":
      return verdictCommand(cfg, op === "verdict.accept" ? "accept" : "reject", params.block, params.text,
        params, params, (cfg) => startStandaloneQueueWhenReady(cfg, undefined, signal), signal);
    case "queue.defer":
      return queueCommand(cfg, { op: "defer", name: params.block, after: params.after, preserve_work: params.preserve }, { ...params, signal });
    case "queue.start":
    case "queue.cancel":
      return queueCommand(cfg, { op: op === "queue.start" ? "start" : "cancel", name: params.name }, { ...params, signal });
    case "queue.move":
      return queueCommand(cfg, { op: "move", name: params.name, position: params.position, json: params.json }, { ...params, signal });
  }
}

export async function runWorkflowOperation(op: string, params: ReviewRequest["params"], signal: AbortSignal): Promise<string> {
  if (!isReviewOperation(op)) throw Error("Unknown review or queue operation");
  const cfg = loadConfig(params.effort, { allowPath: false });
  return executeReview(cfg, { op, params } as ReviewRequest, signal);
}
