import type { SignalOperations } from "../shared/signalProtocol.ts";
import { waitFor } from "./blockControl.ts";
import { loadConfig, type Bag } from "./core.ts";
import { signal as recordSignal } from "./localCommands.ts";

type SignalCommand = "signal.ask" | "signal.done" | "signal.wait";
type SignalParams<K extends SignalCommand = SignalCommand> = SignalOperations[K][0];
type Result = { text: string; exitCode?: 124 };

export async function runSignal<K extends SignalCommand>(
  cfg: Bag, op: K, params: SignalParams<K>, abort?: AbortSignal,
): Promise<Result> {
  abort?.throwIfAborted();
  if (op === "signal.wait" && "until" in params) {
    try { return { text: await waitFor(cfg, params.target, params.until, params.timeout, undefined, abort) }; }
    catch (error) {
      if (error instanceof Error && (error as Error & { exitCode?: number }).exitCode === 124)
        return { text: error.message, exitCode: 124 };
      throw error;
    }
  }
  if (!("block" in params)) throw Error("Expected a calling Rex block.");
  const kind = op === "signal.done" ? "done" : "ask";
  const text = kind === "done" && params.text === undefined
    ? await (await import("./finish.ts")).doneDefault(cfg, undefined, undefined, params.block)
    : params.text ?? "";
  abort?.throwIfAborted();
  return { text: recordSignal(cfg, kind, text, undefined, params.block) };
}

export async function runWorkflowOperation(
  op: SignalCommand, params: SignalParams, abort: AbortSignal,
) {
  return runSignal(loadConfig(params.effort, { allowPath: false }), op, params, abort);
}
