import type { SignalOperations } from "../shared/signalProtocol.ts";
import { waitFor } from "./blockControl.ts";
import { loadConfig, projectBlocks, snapshotArgs, type Bag } from "./core.ts";
import { signal as recordSignal } from "./localCommands.ts";
import { rexOutput } from "./signalDelivery.ts";
import { captureCurrentWork, rememberCompletedWork, type CheckObservation } from "./workOutcomeEvidence.ts";

type SignalCommand = "signal.ask" | "signal.done" | "signal.wait";
type SignalParams = SignalOperations[SignalCommand][0];
type Result = { text: string; exitCode?: 124 };

export async function runSignal(
  cfg: Bag, op: SignalCommand, params: SignalParams, abort?: AbortSignal,
  snapshot?: () => Promise<Bag[]>,
): Promise<Result> {
  abort?.throwIfAborted();
  if (op === "signal.wait" && "until" in params) {
    // The host already owns the decision about whether a captured screen marker answers this work.
    try { return { text: await waitFor(cfg, params.target, params.until, params.timeout, undefined, abort, snapshot, snapshot ? "recorded" : "observe") }; }
    catch (error) {
      if (error instanceof Error && (error as Error & { exitCode?: number }).exitCode === 124)
        return { text: error.message, exitCode: 124 };
      throw error;
    }
  }
  if (!("block" in params)) throw Error("Expected a calling Rex block.");
  const kind = op === "signal.done" ? "done" : "ask";
  const defaultDone = kind === "done" && params.text === undefined;
  const work = defaultDone ? captureCurrentWork(cfg, params.block) : undefined;
  let observation: CheckObservation | undefined;
  const text = defaultDone ? await (await import("./finish.ts")).doneDefault(cfg, undefined, undefined, params.block,
    work ? (checked) => { observation = checked; } : undefined) : params.text ?? "";
  abort?.throwIfAborted();
  const recorded = recordSignal(cfg, kind, text, undefined, params.block);
  if (work && observation) rememberCompletedWork(cfg, work, text, observation);
  return { text: recorded };
}

export async function runWorkflowOperation(
  op: SignalCommand, params: SignalParams, abort: AbortSignal,
) {
  const cfg = loadConfig(params.effort, { allowPath: false });
  if (op !== "signal.wait") return runSignal(cfg, op, params, abort);
  const snap = async (query: Bag) => JSON.parse(await rexOutput(snapshotArgs(query), abort));
  const sid = cfg.session.startsWith("session:") ? cfg.session : (await snap({ name: cfg.session })).sid;
  if (!sid) throw Error("no Rex session named " + cfg.session);
  return runSignal(cfg, op, params, abort, async () => projectBlocks(await snap({ sid }), cfg));
}
