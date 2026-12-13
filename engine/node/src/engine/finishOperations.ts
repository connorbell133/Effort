import { realpathSync } from "node:fs";
import { FINISH_OPERATION_TIMEOUT_MS, PR_OPEN_TIMEOUT_MS, type FinishOperations } from "../shared/finishOperations.ts";
import { executeCallerOperation, type CallerExecutionContext } from "./callerExecution.ts";
import { fill, loadBurst } from "./burst.ts";
import { loadConfig, type Bag } from "./core.ts";
import { checkBurstPr, finishFailure, observeBurstPr, openBurstPr, postBurstProof } from "./finish.ts";
import { topLevel } from "./gitinfo.ts";
import { callerBlock, callerBurst, finishTexts } from "./localCommands.ts";
import { collect } from "./model.ts";
import { withProjectResolution } from "./projectConfig.ts";
import { findPr, recorderAnswerOutcome, RecordingRefusal, requestRecordingOutcome } from "./recorder.ts";

type Operation = keyof FinishOperations;
type Params<K extends Operation> = FinishOperations[K][0];
type Result<K extends Operation> = FinishOperations[K][1];
type Options = { signal?: AbortSignal; onWait?: (text: string) => void };

const operations: { [K in Operation]: (cfg: Bag, params: Params<K>, options: Options) => Result<K> | Promise<Result<K>> } = {
  "pr.open": (cfg, params) => openBurstPr(cfg, params, loadBurst(cfg)),
  "pr.checks": (cfg, params, options) => checkBurstPr(cfg, params, loadBurst(cfg), options),
  "pr.status": (cfg, params) => observeBurstPr(cfg, params, loadBurst(cfg)),
  "proof.post": (cfg, params, options) => postBurstProof(cfg, params, loadBurst(cfg), options.signal),
  "proof.scope": (cfg, params) => ({ mode: hostedFinish(cfg, params) ? "hosted" : "caller" }),
  "recorder.request": async (cfg, params) => {
    const board = await collect(cfg, { forcePoll: true });
    return requestRecordingOutcome(cfg, board, findPr(board.prs, params.pr), { recorder: params.recorder, direct: true, by: params.block ?? null });
  },
  "recorder.answer": (cfg, params) => {
    const cmd = params.kind === "recorded" ? "recorded" : "record-blocked";
    const texts = finishTexts(cfg);
    if (!params.block || !cfg._path)
      return { status: "refused", message: params.block ? fill(texts.not_configured, { session: cfg.session }) : texts.no_block };
    const caller = callerBlock(cfg, cmd, texts, params.block);
    return recorderAnswerOutcome(cfg, params.kind, params.pr, params.text, caller);
  },
};

export async function runFinishOperation<K extends Operation>(cfg: Bag, op: K, params: Params<K>, options: Options = {}): Promise<Result<K>> {
  try {
    options.signal?.throwIfAborted();
    return await operations[op](cfg, params, options);
  } catch (error) {
    if (error instanceof RecordingRefusal) return { status: "refused", message: error.message };
    return finishFailure(error);
  }
}

function hostedFinish(cfg: Bag, params: FinishOperations[Operation][0]) {
  if (params.block && !/^block:[\w-]{1,64}$/.test(params.block)) return false;
  if ("wait" in params && params.wait) return false;
  if (!("cwd" in params)) return true;
  // File targets and other working directories must use the caller's own filesystem and tools.
  if (!params.block || !cfg._path || !/^https?:\/\//.test(params.target)) return false;
  try {
    const checkout = topLevel(params.cwd);
    const { rec } = callerBurst(cfg, {}, params.block);
    return !!checkout && !!rec?.dir && realpathSync(checkout) === realpathSync(rec.dir);
  } catch {
    return false;
  }
}

export function runCallerFinishOperation<K extends Operation>(
  cfg: Bag, caller: CallerExecutionContext, op: K, params: Params<K>, options: Options = {},
): Promise<Result<K>> {
  return executeCallerOperation(cfg, caller, op, params, () => runFinishOperation(cfg, op, params, options), {
    timeoutMs: op === "pr.open" ? PR_OPEN_TIMEOUT_MS : FINISH_OPERATION_TIMEOUT_MS,
    hostCompatible: () => hostedFinish(cfg, params),
  });
}

export function runWorkflowOperation<K extends Operation>(op: K, params: Params<K>, signal?: AbortSignal): Promise<Result<K>> {
  return withProjectResolution(() => runFinishOperation(loadConfig(params.effort, { allowPath: false }), op, params, { signal }));
}
