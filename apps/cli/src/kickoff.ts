import type { Client } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

export async function runKickoff(
  shell: Pick<ShellInvocation, "write">, options: Record<string, unknown>,
  client: Pick<Client, "requestEngine">, effort: string, signal: AbortSignal, env = process.env,
) {
  const callerBlock = env.REX_BLOCK;
  const by = env.REX_EFFORT_BY;
  const codexThread = callerBlock || by ? undefined : env.CODEX_THREAD_ID;
  const text = options.ack;
  let result: string;
  try {
    result = text === undefined
      ? await client.requestEngine("kickoff.read", { effort, json: !!options.json }, signal)
      : await client.requestEngine("kickoff.ack", { effort, text: String(text), callerBlock, codexThread, by }, signal);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "cancelled_before_dispatch") signal.throwIfAborted();
    if (text !== undefined && (code === "disconnected_after_dispatch" || code === "timeout_after_dispatch"))
      throw Error("The owner did not confirm the acknowledgement. Check the kickoff and the source block before retrying.", { cause: error });
    throw error;
  }
  if (typeof result !== "string" || !result)
    throw Error("The owner did not confirm the kickoff command. Check the kickoff and the source block before retrying.");
  shell.write({ kind: "text", text: result });
}
