import type { Client, EngineParams } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

type Args = Record<string, unknown>;
const timeout = (seconds: number) => ({
  timeoutMs: Math.min(2_147_483_647, Math.max(0, seconds) * 1000 + 10_000),
});

export function signalOperation(command: string) {
  switch (command) {
    case "ask": return "signal.ask";
    case "done": return "signal.done";
    case "wait": return "signal.wait";
    case "send": return "block.sendLocal";
  }
}

type Operation = NonNullable<ReturnType<typeof signalOperation>>;

function unknownDelivery(cause?: unknown) {
  return Error("The host could not confirm delivery. Check the block before sending the message again.", { cause });
}

/** The CLI owns this connection. Closing it cancels the owner's wait for an unsent draft. */
export async function runSignal(
  op: Operation, shell: ShellInvocation, args: Args, client: Client, effort: string, env: NodeJS.ProcessEnv, signal: AbortSignal,
) {
  const out = (text: string) => shell.write({ kind: "text", text });
  const block = env.REX_BLOCK;
  const actor = env.REX_EFFORT_BY;
  const disconnect = () => client.stop();
  if (op === "signal.wait" || (op === "block.sendLocal" && args.queue))
    signal.addEventListener("abort", disconnect, { once: true });
  try {
    const target = String(args.name);
    const seconds = Number(args.timeout);
    if (op === "block.sendLocal") {
      if (actor && actor !== "app" && actor !== "engine") throw Error("Unsupported sender identity.");
      const caller = {
        block, codexThread: block || actor ? undefined : env.CODEX_THREAD_ID,
        actor: actor === "app" || actor === "engine" ? actor : undefined,
      } satisfies EngineParams<"block.sendLocal">["caller"];
      const result = await client.requestEngine(op, {
        effort, target, text: String(args.text), timeout: seconds, force: !!args.force, queue: !!args.queue, caller,
      }, signal, timeout(args.queue ? seconds : 60));
      if (!result || typeof result.message !== "string" || !["delivered", "timeout", "unknown"].includes(result.status))
        throw unknownDelivery();
      if (result.status !== "delivered")
        throw Object.assign(Error(result.message), { exitCode: result.status === "timeout" ? 124 : 1 });
      return out(result.message);
    }
    if (op === "signal.wait") {
      const until = args.until as EngineParams<"signal.wait">["until"];
      const result = await client.requestEngine(op, { effort, target, until, timeout: seconds }, signal, timeout(seconds));
      if (!result || typeof result.text !== "string") throw Error("Invalid wait result.");
      if (result.exitCode) throw Object.assign(Error(result.text), { exitCode: result.exitCode });
      return out(result.text);
    }
    if (!block) throw Error(shell.command + " requires a Rex block.");
    // Send the original Rex identity. Only the owner resolves a successor under current state.
    const words = args.text as string[];
    const result = op === "signal.ask"
      ? await client.requestEngine(op, { effort, block, text: words.join(" ") }, signal)
      : await client.requestEngine(op, { effort, block, text: words.length ? words.join(" ") : undefined }, signal, timeout(120));
    if (!result || typeof result.text !== "string") throw Error("Check the Board before repeating this signal.");
    out(result.text);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (op === "block.sendLocal" && (code === "disconnected_after_dispatch" || code === "timeout_after_dispatch")) {
      const uncertain = unknownDelivery(error);
      if (signal.aborted) throw Object.assign(uncertain, { exitCode: signal.reason.exitCode });
      throw uncertain;
    }
    if (signal.aborted) throw signal.reason;
    throw error;
  } finally {
    signal.removeEventListener("abort", disconnect);
  }
}
