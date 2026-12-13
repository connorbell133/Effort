import type { FinishOperations } from "../shared/finishOperations.ts";
import { fill, loadBurst } from "./burst.ts";
import { loadConfig, type Bag } from "./core.ts";
import { checkBurstPr, finishFailure, openBurstPr, postBurstProof } from "./finish.ts";
import { callerBlock, finishTexts } from "./localCommands.ts";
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
  "proof.post": (cfg, params, options) => postBurstProof(cfg, params, loadBurst(cfg), options.signal),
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

export function runWorkflowOperation<K extends Operation>(op: K, params: Params<K>, signal?: AbortSignal): Promise<Result<K>> {
  return withProjectResolution(() => runFinishOperation(loadConfig(params.effort, { allowPath: false }), op, params, { signal }));
}
