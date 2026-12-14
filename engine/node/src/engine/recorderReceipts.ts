import { dirname, resolve } from "node:path";
import type { FinishOperations, RecordingLookupParams, RecordingReceipt, RecordingResult } from "../shared/finishOperations.ts";
import { EngineError } from "../shared/engineProtocol.ts";
import { actions, loadState, type Bag } from "./core.ts";
import { RecordingRefusal } from "./recorder.ts";
import { operationFingerprint, operationJournal, type OperationRecord } from "./operationJournal.ts";

type Kind = RecordingLookupParams["operation"];
type Outcome = { block?: string; result?: RecordingResult };
type Receipt = OperationRecord<Kind, Outcome>;
const journalFor = (cfg: Bag, kind: Kind) => operationJournal<Kind, Outcome>(kind, kind.replace(".", "-") + "-receipts", dirname(cfg.state));
const uncertain = (): RecordingResult => ({ status: "uncertain", message: "Check the Board and the recorder's terminal to confirm the original action." });

function resultOf(cfg: Bag, saved: Receipt): RecordingResult {
  if (saved.outcome.result) return saved.outcome.result;
  const match = actions(cfg, null).find(action => action.request_id === saved.requestId && (
    saved.operation === "recorder.request" ? action.action === "record" : action.action === "recorded" || action.action === "record_blocked"
  ));
  if (match?.action === "record") return { status: "requested", pr: match.pr, recorder: match.name, message: "sent to " + match.name + ": " + match.text };
  if (match) {
    const recorded = match.action === "recorded";
    return { status: recorded ? "recorded" : "blocked", pr: match.pr, recorder: match.name,
      message: (recorded ? "recorded " : "record-blocked recorded for ") + match.pr + " by " + match.name };
  }
  if (saved.operation === "recorder.request") {
    for (const [pr, req] of Object.entries<Bag>(loadState(cfg).requested)) {
      if (req.dispatchId === saved.requestId && req.answered && req.answeredBy === req.block)
        return { status: "requested", pr, recorder: req.recorder, message: "Recording request answered by " + req.recorder + " for " + pr };
    }
  }
  return uncertain();
}

export function lookupRecorderReceipt(cfg: Bag, params: RecordingLookupParams): RecordingReceipt | null {
  if (!cfg._path) return null;
  const saved = journalFor(cfg, params.operation).read(params.requestId);
  if (!saved || saved.state?.path !== resolve(cfg.state) || saved.effort !== cfg.name || saved.outcome.block !== params.block) return null;
  return { requestId: saved.requestId, operation: saved.operation, result: resultOf(cfg, saved) };
}

export async function runRecorderMutation<K extends Kind>(
  cfg: Bag, kind: K, params: FinishOperations[K][0], run: () => RecordingResult | Promise<RecordingResult>,
): Promise<RecordingResult> {
  if (!params.requestId || !cfg._path) return run();
  const journal = journalFor(cfg, kind);
  const release = await journal.lock(params.requestId);
  if (!release) return uncertain();
  try {
    const fingerprint = operationFingerprint(params);
    const saved = journal.read(params.requestId);
    if (saved) {
      if (saved.fingerprint !== fingerprint || saved.state?.path !== resolve(cfg.state))
        throw new EngineError("invalid_request", "This recorder request ID identifies different input.");
      return resultOf(cfg, saved);
    }
    const receipt = { ...journal.create(params.requestId, cfg.name, fingerprint, { block: params.block }), state: { path: resolve(cfg.state), effort: cfg.name } };
    journal.save(receipt);
    let result: RecordingResult;
    try {
      result = await run();
    } catch (error) {
      if (!(error instanceof RecordingRefusal)) return uncertain();
      result = { status: "refused", message: error.message };
    }
    if (result.status !== "uncertain") journal.save({ ...receipt, outcome: { ...receipt.outcome, result } });
    return result;
  } finally {
    release();
  }
}
