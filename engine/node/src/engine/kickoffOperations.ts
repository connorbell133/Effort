import type { EngineParams } from "../shared/engineProtocol.ts";
import { loadBurst } from "./burst.ts";
import { loadConfig } from "./core.ts";
import { ackKickoff, showKickoff } from "./kickoff.ts";
import { sendFromCli } from "./signalDelivery.ts";

export async function runWorkflowOperation(op: string, params: EngineParams<"kickoff.read" | "kickoff.ack">, signal: AbortSignal) {
  const cfg = loadConfig(params.effort, { allowPath: false });
  if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
  signal.throwIfAborted();
  if (op === "kickoff.read") return showKickoff(cfg, (params as EngineParams<"kickoff.read">).json);
  if (op !== "kickoff.ack") throw Error("Unknown kickoff operation");
  const { text, callerBlock, codexThread, by } = params as EngineParams<"kickoff.ack">;
  return ackKickoff(cfg, text, loadBurst(cfg).texts, async (src, message) => {
    const target = loadConfig(src.effort, { allowPath: false });
    if (!target._path) throw Error("the kickoff's source effort " + src.effort + " is gone");
    const delivery = await sendFromCli(target, {
      target: src.block, text: message, timeout: 600, force: false, queue: false,
      caller: { block: callerBlock, codexThread },
    }, { by, signal });
    if (delivery.status !== "delivered") throw Error(delivery.message);
    return delivery.message;
  });
}
