import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EngineError, validateEngineRequest, type EngineRequest } from "../shared/engineProtocol.ts";
import { FINISH_OPERATION_TIMEOUT_MS, PR_OPEN_TIMEOUT_MS } from "../shared/finishOperations.ts";
import { UPKEEP_TIMEOUT_MS, applyUpkeep, previewUpkeep } from "./upkeepOperation.ts";
import { withCommandDeadline } from "./commandDeadline.ts";
import { callerForConfig } from "./configReads.ts";
import { loadConfig, rawBlocks, sessions, type Bag } from "./core.ts";
import { runFinishOperation } from "./finishOperations.ts";
import { withProjectResolution } from "./projectConfig.ts";
import { runTerminalOperation } from "./terminalOperations.ts";
import { archived } from "./upkeep.ts";

type Request = Extract<EngineRequest, { op:
  "caller.resolve" | "pr.open" | "pr.checks" | "pr.status" | "proof.post" | "recorder.request" | "recorder.answer" |
  "recorder.lookup" | "archived" | "upkeep.preview" | "upkeep.apply" | "terminal.reopen" }>;

function scopedConfig(selection: string) {
  const cfg = loadConfig(selection);
  if ((/[/\\]/.test(selection) || selection.endsWith(".json")) && (!cfg._path || resolve(cfg._path) !== resolve(selection)))
    throw new EngineError("invalid_request", "The explicit effort config path did not resolve to the selected file.");
  if (!cfg._path) throw new EngineError("invalid_request", "Select a configured effort with -e before running this command.");
  return cfg;
}

async function dispatch(cfg: Bag, request: Request, signal: AbortSignal) {
  const { op, params } = request;
  if (op === "caller.resolve") return callerForConfig(cfg, process.env.REX_BLOCK);
  if (params.effort !== cfg.name) throw new EngineError("invalid_request", "The selected effort changed before delivery.");
  switch (op) {
    case "archived": {
      try {
        const sid = sessions().find(s => s.label === cfg.session || s.session_id === cfg.session)?.session_id;
        return archived(cfg, new Set(sid ? rawBlocks(sid, cfg).map(row => row.id) : []));
      } catch {
        return archived(cfg);
      }
    }
    case "upkeep.preview": return previewUpkeep(cfg, params, signal);
    case "upkeep.apply": return applyUpkeep(cfg, params, params.expected, signal, params.actor);
    case "terminal.reopen": return runTerminalOperation(cfg, op, params, signal);
  }
  // A receipt remains readable when its original block is gone. Every new effect receives fresh caller validation.
  if (op !== "recorder.lookup" && params.block && callerForConfig(cfg, params.block).block !== params.block)
    throw new EngineError("invalid_request", "The calling Rex block is no longer in the selected effort.");
  if (op === "proof.post" && resolve(params.cwd) !== process.cwd())
    throw new EngineError("invalid_request", "Use the invoking checkout to post proof.");
  return runFinishOperation(cfg, op, params, { signal });
}

/** One inherited local process, with the same operations and locks as the daemon. The socket cannot enter it. */
export async function callerDeliveryMain(args: string[]) {
  if (args.length) throw Error("Read the scoped delivery request on stdin.");
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const { selection, request: frame } = JSON.parse(readFileSync(0, "utf8"));
    if (typeof selection !== "string" || selection.includes("\0"))
      throw new EngineError("invalid_request", "Invalid effort selection.");
    const request = validateEngineRequest(frame);
    if (!["caller.resolve", "pr.open", "pr.checks", "pr.status", "proof.post", "recorder.request", "recorder.answer",
      "recorder.lookup", "archived", "upkeep.preview", "upkeep.apply", "terminal.reopen"].includes(request.op))
      throw new EngineError("unsupported_operation", "Unsupported scoped delivery operation.");
    const budget = request.op === "pr.open" ? PR_OPEN_TIMEOUT_MS : request.op === "upkeep.preview" || request.op === "upkeep.apply"
      ? UPKEEP_TIMEOUT_MS : request.op === "terminal.reopen" ? 120_000 : FINISH_OPERATION_TIMEOUT_MS;
    const result = await withCommandDeadline(Date.now() + budget, () => withProjectResolution(() =>
      dispatch(scopedConfig(selection), request as Request, controller.signal)));
    console.log(JSON.stringify({ result: result ?? null }));
  } catch (error) {
    console.log(JSON.stringify({ error: {
      code: error instanceof EngineError ? error.code : "operation_failed",
      message: error instanceof Error ? error.message : String(error),
    } }));
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}
