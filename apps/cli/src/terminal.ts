import { randomUUID } from "node:crypto";
import type { Client, EngineResult } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

type Args = Record<string, unknown>;

export function terminalOperation(command: string, args: Args) {
  if (command === "capture" && typeof args.n === "number" && args.n >= 1 && args.n <= 10_000) return "terminal.capture";
  if (command === "key" && Array.isArray(args.keys) && args.keys.length > 0 && args.keys.length <= 32 &&
      args.keys.every(k => typeof k === "string" && k.length > 0 && k.length <= 128)) return "terminal.key";
}

/** Resolve names, suffixes and successors on the owner. A key must stay pinned to the observed block. */
export async function runTerminal(
  op: "terminal.capture" | "terminal.key", shell: Pick<ShellInvocation, "write">, args: Args,
  client: Pick<Client, "requestEngine">, effort: string, signal: AbortSignal,
): Promise<boolean> {
  const target = String(args.name);
  const resolved = await client.requestEngine("terminal.resolve", { effort, target }, signal);
  if (!resolved || typeof resolved.block !== "string" || !/^block:[\w-]{1,64}$/.test(resolved.block))
    throw Error("The engine did not identify a live terminal.");
  const { block } = resolved;
  signal.throwIfAborted();
  if (op === "terminal.capture") {
    const result = await client.requestEngine(op, { effort, block, lines: Number(args.n) }, signal);
    if (result?.block !== block || typeof result.text !== "string") throw Error("The terminal changed. Check the block before reading it again.");
    // The v1 owner caps its response. A full buffer cannot establish the complete legacy output.
    if (result.text.length >= 64 * 1024) return false;
    shell.write({ kind: "text", text: result.text });
    return true;
  }

  const requestId = randomUUID();
  const unclear = (cause?: unknown) => Error("The engine did not confirm the keys. Inspect " + block +
    " before pressing them again. Request " + requestId + ".", { cause });
  let receipt: EngineResult<"terminal.key">;
  try {
    receipt = await client.requestEngine(op, { effort, block, keys: args.keys as string[], requestId }, signal, { timeoutMs: 35_000 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "timeout_after_dispatch" || code === "disconnected_after_dispatch") throw unclear(error);
    if (code === "cancelled_before_dispatch") signal.throwIfAborted();
    throw error;
  }
  if (receipt?.status === "uncertain" || receipt?.status === "in_progress") throw Error(receipt.message + " Request " + requestId + ".");
  const value = receipt?.status === "done" ? receipt.value : undefined;
  if (value?.block !== block || typeof value.name !== "string" || !Array.isArray(value.keys) ||
      value.keys.length !== (args.keys as string[]).length || !value.keys.every(key => typeof key === "string")) throw unclear();
  shell.write({ kind: "text", text: "pressed " + value.keys.join(" ") + " in " + value.name });
  return true;
}
