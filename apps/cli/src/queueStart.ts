import type { Client, EngineParams } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

export function manualQueueStartName(args: Record<string, unknown>, env = process.env): string | undefined {
  if (args.op !== "start" || typeof args.name !== "string" || !args.name.trim() ||
      env.REX_EFFORT_QUEUE_CLAIM || env.REX_EFFORT_DIRECT_ENGINE === "1") return;
  return args.name;
}

function unknownQueueStart(cause?: unknown) {
  return Error("The host did not confirm the queue start. Check the queue and Rex before retrying.", { cause });
}

export async function observeQueueEntry(client: Pick<Client, "requestEngine">, effort: string, name: string, signal: AbortSignal) {
  const board = await client.requestEngine("board", { effort }, signal);
  signal.throwIfAborted();
  if (board?.name !== effort || !Array.isArray(board.queue)) throw Error("The queue is unavailable. Refresh the Board and try again.");
  const entry = board.queue.find(row => typeof row?.name === "string" && row.name.toLowerCase() === name.toLowerCase());
  if (!entry) throw Error("no queued burst named " + name);
  const { identity, after } = entry;
  if (typeof identity !== "string" || !identity.trim() || typeof after !== "string" || !after.trim())
    throw Error("The queued burst has no confirmed identity or predecessor. Refresh the Board and try again.");
  return { name: String(entry.name), identity, after };
}

export async function runManualQueueStart(
  shell: Pick<ShellInvocation, "write">,
  args: Record<string, unknown>, client: Pick<Client, "requestEngine">, effort: string, signal: AbortSignal, env = process.env,
): Promise<void> {
  const name = manualQueueStartName(args, env);
  if (!name) throw Error("Expected a named manual queue start.");

  // The owner revalidates both values under its queue lock. Never choose a replacement by name on retry.
  const { identity, after } = await observeQueueEntry(client, effort, name, signal);

  const callerBlock = env.REX_BLOCK;
  const params = { effort, name, callerBlock, by: callerBlock || env.REX_EFFORT_BY,
    expectedQueueId: identity, expectedAfter: after } satisfies EngineParams<"queue.start">;
  let text: unknown;
  try {
    text = await client.requestEngine("queue.start", params, signal, { timeoutMs: 125_000 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "disconnected_after_dispatch" || code === "timeout_after_dispatch") throw unknownQueueStart(error);
    if (code === "cancelled_before_dispatch") signal.throwIfAborted();
    throw error;
  }
  if (typeof text !== "string") throw unknownQueueStart();
  shell.write({ kind: "text", text });
}
