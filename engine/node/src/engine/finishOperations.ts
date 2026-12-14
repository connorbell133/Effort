import { EngineError } from "../shared/engineProtocol.ts";
import { lookupRecorderReceipt, runRecorderMutation } from "./recorderReceipts.ts";
import { realpathSync } from "node:fs";
import { FINISH_OPERATION_TIMEOUT_MS, PR_OPEN_TIMEOUT_MS, type FinishOperations } from "../shared/finishOperations.ts";
import { executeCallerOperation, type CallerExecutionContext } from "./callerExecution.ts";
import { fill, loadBurst } from "./burst.ts";
import { loadConfig, type Bag } from "./core.ts";
import { checkBurstPr, finishFailure, formatPrChecks, formatPrOpen, formatProofPost, observeBurstPr, openOwnedPr, postBurstProof } from "./finish.ts";
import { topLevel } from "./gitinfo.ts";
import { callerBlock, callerBurst, finishTexts } from "./localCommands.ts";
import { collect } from "./model.ts";
import { withProjectResolution } from "./projectConfig.ts";
import { findPr, recorderAnswerOutcome, RecordingRefusal, requestRecordingOutcome } from "./recorder.ts";

type Operation = keyof FinishOperations;
type Params<K extends Operation> = FinishOperations[K][0];
type Result<K extends Operation> = FinishOperations[K][1];
type Options = { signal?: AbortSignal; onWait?: (text: string) => void; hosted?: boolean };

const operations: { [K in Operation]: (cfg: Bag, params: Params<K>, options: Options) => Result<K> | Promise<Result<K>> } = {
  "pr.open": async (cfg, params, options) => {
    const conf = loadBurst(cfg);
    const result = await openOwnedPr(cfg, params, conf, options.signal);
    return params.format && "branch" in result ? { ...result, display: formatPrOpen(result, conf.texts.finish_commands) } : result;
  },
  "pr.checks": async (cfg, params, options) => {
    const conf = loadBurst(cfg);
    const result = await checkBurstPr(cfg, params, conf, options);
    return params.format && result.status === "checked"
      ? { ...result, display: formatPrChecks(result, params.format === "json", conf.texts.finish_commands).text } : result;
  },
  "pr.status": (cfg, params) => observeBurstPr(cfg, params, loadBurst(cfg)),
  "proof.post": async (cfg, params, options) => {
    const cwd = options.hosted ? hostedProofPath(cfg, params) : params.cwd;
    if (!cwd) return { status: "refused", message: "This proof is outside the calling block's recorded Git checkout. Check the project before trying again." };
    const conf = loadBurst(cfg);
    const result = await postBurstProof(cfg, { ...params, cwd }, conf, options.signal);
    return params.format && "head" in result ? { ...result, display: formatProofPost(result, conf.texts.finish_commands) } : result;
  },
  "proof.scope": (cfg, params) => ({ mode: hostedFinish(cfg, params) ? "hosted" : "caller" }),
  "recorder.request": (cfg, params) => runRecorderMutation(cfg, "recorder.request", params, async () => {
    const board = await collect(cfg, { forcePoll: true });
    return requestRecordingOutcome(cfg, board, findPr(board.prs, params.pr), {
      recorder: params.recorder, direct: !params.viaOrchestrator, by: params.block ?? null, requestId: params.requestId,
    });
  }),
  "recorder.answer": (cfg, params) => runRecorderMutation(cfg, "recorder.answer", params, () => {
    const cmd = params.kind === "recorded" ? "recorded" : "record-blocked";
    const texts = finishTexts(cfg);
    if (!params.block || !cfg._path)
      return { status: "refused", message: params.block ? fill(texts.not_configured, { session: cfg.session }) : texts.no_block };
    const caller = callerBlock(cfg, cmd, texts, params.block);
    return recorderAnswerOutcome(cfg, params.kind, params.pr, params.text, caller, params.requestId);
  }),
  "recorder.lookup": lookupRecorderReceipt,
};

export async function runFinishOperation<K extends Operation>(cfg: Bag, op: K, params: Params<K>, options: Options = {}): Promise<Result<K>> {
  try {
    options.signal?.throwIfAborted();
    return await operations[op](cfg, params, options);
  } catch (error) {
    if (op === "recorder.lookup" || error instanceof EngineError && error.code === "invalid_request") throw error;
    if (error instanceof RecordingRefusal) return { status: "refused", message: error.message } as Result<K>;
    return finishFailure(error) as Result<K>;
  }
}

function hostedProofPath(cfg: Bag, params: Params<"proof.post">): string | null {
  if (!params.block || !cfg._path || !/^https?:\/\//.test(params.target)) return null;
  try {
    const checkout = topLevel(params.cwd);
    const { rec } = callerBurst(cfg, {}, params.block);
    if (checkout && rec?.dir && realpathSync(checkout) === realpathSync(rec.dir)) return realpathSync(checkout);
  } catch {
    // This invocation retains its own files and account.
  }
  return null;
}

function hostedFinish(cfg: Bag, params: FinishOperations[Operation][0]) {
  if (params.block && !/^block:[\w-]{1,64}$/.test(params.block)) return false;
  if ("wait" in params && params.wait) return false;
  return !("cwd" in params) || !!hostedProofPath(cfg, params);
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
  return withProjectResolution(() => runFinishOperation(loadConfig(params.effort, { allowPath: false }), op, params, { signal, hosted: true }));
}
