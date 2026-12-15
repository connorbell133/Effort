import { isReviewOperation } from "@effort/ui/review-actions";
import type { EngineParams } from "@effort/client-ts";
import { effortArg } from "./desktopArguments.ts";
import { changed, viaEngineMutation } from "./rexConnection.ts";
import { engineRequired } from "./engineRequired.ts";

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function requiredIdentity(input: unknown): unknown {
  if (typeof input !== "string" || !input) throw Error("The queued burst changed. Refresh the Board and try again.");
  return input;
}

function reviewRequest(effort: string, action: unknown) {
  if (!record(action) || typeof action.op !== "string" || !isReviewOperation(action.op)) throw Error("Unknown review or queue action.");
  const base = { effort, by: "app" };
  const { op } = action;
  let params: Record<string, unknown>;
  if (op === "queue.defer" || op === "verdict.accept" || op === "verdict.reject") {
    if (typeof action.block !== "string" || !/^block:[\w-]{1,64}$/.test(action.block) || action.expectedRound === undefined)
      throw Error("Refresh the Board to review the current block and work round.");
    const block = { block: action.block, expectedRound: action.expectedRound, expectedCheckout: action.expectedCheckout };
    params = op === "queue.defer" ? { ...base, ...block, after: action.after, preserve: action.preserve }
      : { ...base, ...block, text: action.text, expectedDone: action.expectedDone };
  } else {
    const queue = { name: action.name, expectedQueueId: requiredIdentity(action.expectedQueueId),
      expectedAfter: action.expectedAfter, expectedCheckout: action.expectedCheckout };
    params = op === "queue.move" ? { ...base, ...queue, position: action.position, json: action.json } : { ...base, ...queue };
  }
  // The host rechecks this exact selection using its own state.
  return { op, params: params as EngineParams<typeof op> };
}

export async function reviewAction(effort: string, action: unknown): Promise<string> {
  const target = effortArg(effort);
  const { op, params } = reviewRequest(target, action);
  const timeoutMs = op === "queue.start" ? 125_000 : 30_000;
  try {
    const options = { timeoutMs };
    return await viaEngineMutation(op, params, engineRequired, undefined, options);
  } finally { changed({ effort: target }); }
}
