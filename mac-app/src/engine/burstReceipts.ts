import type { BurstCreateReceipt, OperationReceipt } from "../shared/effort.ts";
import { checkDependentPlacement, EngineError, type EngineParams } from "../shared/engineProtocol.ts";
import { withCommandDeadline } from "./commandDeadline.ts";
import { loadConfig, loadState, type Bag } from "./core.ts";
import { operationFingerprint, operationJournal, type OperationRecord } from "./operationJournal.ts";
import { createBurst, type BurstCreateContext } from "./launch.ts";

export type BurstSubmission = EngineParams<"burst.create">;
type Pending = { phase: "pending"; step?: "creating" | "created" | "removed"; block?: string };
type Receipt = OperationRecord<"burst.create", Pending | BurstCreateReceipt>;
const journal = operationJournal<"burst.create", Receipt["outcome"]>("burst.create", "burst-receipts");

export const burstFingerprint = operationFingerprint;

function recover(cfg: Bag, receipt: Receipt): BurstCreateReceipt | null {
  const st = loadState(cfg);
  const candidates = Object.entries<Bag>(st.spawned).filter(([, item]) => item.request_id === receipt.requestId);
  if (candidates.length > 1) return null;
  if (candidates.length) {
    const [block, saved] = candidates[0]!;
    return {
      phase: "started", effort: cfg.name, requestId: receipt.requestId, name: saved.name,
      block, label: saved.label ?? saved.name + " " + block, harness: "waiting",
    };
  }
  const queue = st.queue.find((item: Bag) => item.request_id === receipt.requestId);
  if (queue?.status === "failed") return {
    phase: "failed", effort: cfg.name, requestId: receipt.requestId,
    message: queue.error || "The queued burst failed to start.",
  };
  if (queue) return {
    phase: queue.status === "starting" ? "starting" : "queued",
    effort: cfg.name, requestId: receipt.requestId, name: queue.name, queueId: receipt.requestId,
    after: queue.after, afterName: queue.after_name,
  };
  return null;
}

function uncertain(receipt: Receipt): BurstCreateReceipt {
  const block = "block" in receipt.outcome ? receipt.outcome.block : undefined;
  return {
    phase: "uncertain", effort: receipt.effort, requestId: receipt.requestId, ...(block ? { block } : {}),
    message: "The host could not confirm whether this burst started. Check the Board and Rex before starting another burst.",
  };
}

/** A refusal can establish lack of dispatch only when this request has no saved or active receipt. */
export async function receiptBeforeAdmissionFailure(params: BurstSubmission, fingerprint: string): Promise<BurstCreateReceipt | null> {
  const { requestId, effort } = params;
  const release = await journal.lock(requestId);
  try {
    const current = journal.read(requestId);
    if (current && current.fingerprint !== fingerprint)
      throw new EngineError("invalid_request", "This request ID was already used for different burst settings.");
    if (!release) return { phase: "in_progress", effort, requestId, message: "The host is still handling this burst request." };
    if (!current) return null;
    return current.outcome.phase === "pending" ? uncertain(current) : current.outcome;
  } finally { release?.(); }
}

/** A receipt exists before any external work. The request lock works across engine restarts and workers. */
export async function submitBurst(params: BurstSubmission, signal?: AbortSignal): Promise<BurstCreateReceipt> {
  checkDependentPlacement(params);
  const { requestId, effort, profile, repo, dir, base, name, parent, after, skills, without, task } = params;
  const fingerprint = burstFingerprint(params);
  const release = await journal.lock(requestId);
  if (!release) {
    const current = journal.read(requestId);
    if (current && current.fingerprint !== fingerprint)
      throw new EngineError("invalid_request", "This request ID was already used for different burst settings.");
    return { phase: "in_progress", effort, requestId, message: "The host is still handling this burst request." };
  }
  try {
    const current = journal.read(requestId);
    if (current) {
      if (current.fingerprint !== fingerprint) throw new EngineError("invalid_request", "This request ID was already used for different burst settings.");
      if (!["pending", "uncertain"].includes(current.outcome.phase)) return current.outcome as BurstCreateReceipt;
      const outcome = recover(loadConfig(effort, { allowPath: false }), current) ?? uncertain(current);
      journal.save({ ...current, outcome });
      return outcome;
    }

    const receipt = journal.create(requestId, effort, fingerprint, { phase: "pending" });
    journal.save(receipt);
    const pending: Pending = { phase: "pending" };
    const onBlockChange: NonNullable<BurstCreateContext["onBlockChange"]> = (step, block, resources) => {
      Object.assign(pending, { step, block });
      receipt.resources = { ...resources, ...(step === "created" && block ? { block } : {}) };
      journal.save({ ...receipt, outcome: pending });
    };
    let outcome: BurstCreateReceipt;
    let cfg: Bag | undefined;
    try {
      cfg = loadConfig(effort, { allowPath: false });
      receipt.state = { path: cfg.state, effort: cfg.name };
      journal.save(receipt);
      outcome = await createBurst(cfg, {
        profile, repo, dir, base, name, parent, after, skill: skills, without_skill: without, prompt: task,
        approved: true, from_orchestrator: !after,
      }, { requestId, cwd: process.cwd(), actor: "app", onBlockChange, signal });
    } catch (error) {
      const interrupted = { ...receipt, outcome: pending };
      try {
        const recovered = cfg && recover(cfg, interrupted);
        outcome = recovered ?? (pending.step === "creating" || pending.step === "created" ? uncertain(interrupted) : {
          phase: "failed", effort, requestId, message: String(error instanceof Error ? error.message : error).slice(0, 2000),
        });
      } catch {
        outcome = uncertain(interrupted);
      }
    }
    if ("queueId" in outcome) receipt.resources = { ...receipt.resources, queue: outcome.queueId };
    journal.save({ ...receipt, outcome });
    return outcome;
  } finally {
    release();
  }
}

const needsReconciliation = (record: Receipt) =>
  ["pending", "uncertain", "queued", "starting"].includes(record.outcome.phase);

function receiptView(record: Receipt, result: BurstCreateReceipt): OperationReceipt {
  const { operation, host, createdAt, updatedAt } = record;
  const resources = { ...record.resources, ...("block" in result && result.block ? { block: result.block } : {}) };
  return { operation, host, createdAt, updatedAt, resources, result };
}

/** Read the current result without dispatching the operation. Only recorded identities prove a launch. */
export async function lookupBurstOperation(effort: string, requestId: string): Promise<OperationReceipt | null> {
  const before = journal.read(requestId);
  if (!before || before.effort !== effort) return null;
  if (!needsReconciliation(before)) return receiptView(before, before.outcome as BurstCreateReceipt);

  const release = await journal.lock(requestId);
  if (!release) {
    return receiptView(before, { phase: "in_progress", effort, requestId, message: "The host is still handling this burst request." });
  }
  try {
    const record = journal.read(requestId);
    if (!record || record.effort !== effort) return null;
    if (!needsReconciliation(record)) return receiptView(record, record.outcome as BurstCreateReceipt);
    let proven: BurstCreateReceipt | null;
    try {
      // Older receipts have only an effort name. Bound the legacy config lookup so a sleeping Rex can't block lookup.
      const cfg = record.state ? { state: record.state.path, name: record.state.effort }
        : withCommandDeadline(Date.now() + 250, () => loadConfig(effort, { allowPath: false }));
      proven = recover(cfg, record);
    } catch {
      return receiptView(record, uncertain(record));
    }
    if (!proven) return receiptView(record, uncertain(record));
    if (proven.phase !== record.outcome.phase) {
      const resources = { ...record.resources, ...("block" in proven && proven.block ? { block: proven.block } : {}) };
      journal.save({ ...record, resources, outcome: proven });
    }
    return receiptView(record, proven);
  } finally { release(); }
}
