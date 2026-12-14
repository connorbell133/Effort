import type { Client, DeferSelection, EngineOperation, ReviewSelection } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

type Review = { op: "verdict.select"; kind: "accept" | "reject"; target: string; text: string }
  | { op: "queue.defer.select"; target: string; after: string; preserve: boolean }
  | { op: "queue.list"; json: boolean };

export function reviewCommand(command: string, args: Record<string, unknown>): Review | undefined {
  if (command === "accept" || command === "reject") {
    const text = (args.text as string[]).join(" ");
    if (command === "reject" && !text.trim()) throw Error('say what is missing: rex-effort reject BLOCK "what is missing"');
    return { op: "verdict.select", kind: command, target: String(args.block), text };
  }
  if (command !== "queue") return;
  if (!args.op) return { op: "queue.list", json: !!args.json };
  if (args.op === "defer") {
    if (!args.name) throw Error("name the queued burst");
    if (!args.after) throw Error("rex-effort queue defer BLOCK --after OTHER");
    return { op: "queue.defer.select", target: String(args.name), after: String(args.after), preserve: !!args.preserve_work };
  }
}

function validSelection(value: ReviewSelection | DeferSelection | undefined) {
  return value && typeof value.block === "string" && /^block:[\w-]{1,64}$/.test(value.block)
    && Number.isSafeInteger(value.expectedRound) && value.expectedRound >= 0
    && (value.expectedCheckout === null || (typeof value.expectedCheckout === "string" && value.expectedCheckout.startsWith("/")));
}

export async function runReview(
  shell: Pick<ShellInvocation, "write">, review: Review, client: Pick<Client, "requestEngine">, effort: string,
  waitFor: (operation: EngineOperation) => Promise<void>, signal: AbortSignal, env = process.env,
) {
  const callerBlock = env.REX_BLOCK;
  const caller = { effort, callerBlock, by: callerBlock || env.REX_EFFORT_BY };
  let result: string;
  try {
    switch (review.op) {
      case "verdict.select": {
        const { kind, target, text } = review;
        const selection = await client.requestEngine(review.op, { effort, kind, target, text }, signal);
        if (!validSelection(selection) || !["live", "recorded"].includes(selection.expectedAvailability)
          || (kind === "reject" && selection.expectedAvailability !== "live")
          || (selection.expectedDone !== null && typeof selection.expectedDone !== "string"))
          throw Error("The owner did not confirm which work to judge. Check the Board and try again.");
        const op = kind === "accept" ? "verdict.accept" : "verdict.reject";
        await waitFor(op);
        const { block, expectedCheckout, expectedRound, expectedAvailability, expectedDone } = selection;
        result = await client.requestEngine(op, { ...caller, block, expectedCheckout, expectedRound, expectedAvailability, expectedDone, text }, signal);
        break;
      }
      case "queue.defer.select": {
        const { target, after, preserve } = review;
        const selection = await client.requestEngine(review.op, { effort, target, after }, signal);
        if (!validSelection(selection) || typeof selection.expectedPredecessor !== "string" || !selection.expectedPredecessor
          || (selection.expectedPredecessorQueueId !== null && typeof selection.expectedPredecessorQueueId !== "string"))
          throw Error("The owner did not confirm the deferred burst and its predecessor. Check the Board and try again.");
        await waitFor("queue.defer");
        const { block, expectedCheckout, expectedRound, expectedPredecessor, expectedPredecessorQueueId } = selection;
        result = await client.requestEngine("queue.defer",
          { ...caller, block, expectedCheckout, expectedRound, expectedPredecessor, expectedPredecessorQueueId, after, preserve }, signal);
        break;
      }
      case "queue.list":
        result = await client.requestEngine(review.op, { effort, json: review.json }, signal);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "cancelled_before_dispatch") signal.throwIfAborted();
    if (review.op !== "queue.list" && (code === "disconnected_after_dispatch" || code === "timeout_after_dispatch"))
      throw Object.assign(Error("The owner did not confirm the command. Check the Board before retrying.", { cause: error }),
        signal.aborted ? { exitCode: signal.reason?.exitCode } : {});
    throw error;
  }
  if (typeof result !== "string" || !result)
    throw Error("The owner did not confirm the command. Check the Board before retrying.");
  shell.write({ kind: "text", text: result });
}
