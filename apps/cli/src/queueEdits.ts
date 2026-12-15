import { opendirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Client } from "@effort/client-ts";
import { observeQueueEntry } from "./queueStart.ts";
import type { ShellInvocation } from "./shell/run.ts";

type Options = Record<string, unknown>;
type QueueEdit = { op: "queue.cancel"; name: string } |
  { op: "queue.move"; name: string; position: number; json: boolean };

export function manualQueueEdit(args: Options, env = process.env): QueueEdit | undefined {
  const { name, position } = args;
  if (typeof name !== "string" || !name.trim() || env.REX_EFFORT_DIRECT_ENGINE === "1" || env.REX_EFFORT_QUEUE_CLAIM) return;
  if (env.REX_BLOCK && !/^block:[\w-]{1,64}$/.test(env.REX_BLOCK)) return;
  if (args.op === "cancel") return { op: "queue.cancel", name };
  if (args.op === "move" && typeof position === "number" && Number.isSafeInteger(position) && position > 0)
    return { op: "queue.move", name, position, json: !!args.json };
}

export function queueEditUnavailable(effort: string): Error {
  const reconnect = Error("The Effort engine's Rex link is down. Reconnect Rex before changing the queue.");
  if (!effort || /^(session|block):/.test(effort)) return reconnect;
  const home = process.env.REX_EFFORT_HOME || "~/.rex-effort";
  const directory = join(home === "~" ? homedir() : home.startsWith("~/") ? join(homedir(), home.slice(2)) : home, "efforts");
  try {
    // An entry may configure the effort under a different filename. Leave selection to the owner.
    const entries = opendirSync(directory);
    try { if (entries.readSync()) return reconnect; }
    finally { entries.closeSync(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return reconnect;
  }
  return Error(effort + " is not a configured effort");
}

function unknownQueueEdit(cause?: unknown) {
  return Error("The host did not confirm the queue change. Check the queue before retrying.", { cause });
}

function validMoveReply(text: string, json: boolean) {
  if (!json) return !!text;
  try {
    const rows: unknown = JSON.parse(text);
    return Array.isArray(rows) && rows.every(row => typeof row?.name === "string" && Number.isSafeInteger(row.position) && row.position > 0);
  }
  catch { return false; }
}

export async function runQueueEdit(
  shell: Pick<ShellInvocation, "write">,
  edit: QueueEdit, client: Pick<Client, "requestEngine">, effort: string, signal: AbortSignal, env = process.env,
): Promise<void> {
  const { name, identity, after } = await observeQueueEntry(client, effort, edit.name, signal).catch(error => {
    signal.throwIfAborted();
    throw error;
  });
  const callerBlock = env.REX_BLOCK;
  const selection = { effort, name: edit.name, callerBlock, by: callerBlock || env.REX_EFFORT_BY,
    expectedQueueId: identity, expectedAfter: after };
  let text: unknown;
  try {
    const params = edit.op === "queue.move" ? { ...selection, position: edit.position, json: edit.json } : selection;
    text = await client.requestEngine(edit.op, params, signal, { timeoutMs: 30_000 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "disconnected_after_dispatch" || code === "timeout_after_dispatch") {
      const failure = unknownQueueEdit(error);
      throw signal.aborted ? Object.assign(failure, { exitCode: signal.reason?.exitCode }) : failure;
    }
    if (code === "cancelled_before_dispatch") signal.throwIfAborted();
    throw error;
  }
  if (typeof text !== "string" || (edit.op === "queue.cancel" ? text !== "cancelled " + name : !validMoveReply(text, edit.json)))
    throw unknownQueueEdit();
  shell.write({ kind: "text", text });
}
