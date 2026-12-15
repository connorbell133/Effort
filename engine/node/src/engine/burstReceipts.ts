import type { BurstCreateReceipt, OperationReceipt } from "../shared/effort.ts";
import { checkDependentPlacement, EngineError, type EngineParams } from "../shared/engineProtocol.ts";
import { withCommandDeadline } from "./commandDeadline.ts";
import { loadConfig, loadState, successor, type Bag } from "./core.ts";
import { operationFingerprint, operationJournal, type OperationRecord } from "./operationJournal.ts";
import { createBurst, holdEffortName, standing, type BurstCreateContext } from "./launch.ts";

import { loadBurstScope, standingName } from "./burstCliScope.ts";
import { loadCallerBurstScope, requireFreshBurstCaller } from "./callerBurst.ts";

export type BurstSubmission = EngineParams<"burst.create" | "burst.cli.create">;
type Pending = { phase: "pending"; step?: "creating" | "created" | "removed"; block?: string };
type Receipt = OperationRecord<"burst.create", Pending | BurstCreateReceipt>;
const journal = operationJournal<"burst.create", Receipt["outcome"]>("burst.create", "burst-receipts");

export const burstFingerprint = operationFingerprint;

function recover(cfg: Bag, receipt: Receipt): BurstCreateReceipt | null {
  const st = loadState(cfg);
  const candidates = new Map(Object.entries<Bag>({ ...st.archived, ...st.spawned })
    .filter(([, item]) => item.request_id === receipt.requestId)
    .map(([block, saved]) => [successor(st, block), saved] as const));
  if (candidates.size > 1) return null;
  if (candidates.size) {
    const [block, saved] = candidates.entries().next().value!;
    if (receipt.resources?.queue) {
      const { queue, block: previous, session } = receipt.resources;
      receipt.resources = { queue, checkout: saved.dir || saved.cwd, ...(previous === block ? { session } : {}) };
    }
    return {
      phase: "started", effort: cfg.name, requestId: receipt.requestId, name: saved.name,
      block, label: saved.label ?? saved.name + " " + block, harness: "waiting",
    };
  }
  const queue = st.queue.find((item: Bag) => item.request_id === receipt.requestId);
  if (queue) {
    const current = queue.claim?.resources;
    receipt.resources = { queue: receipt.requestId, ...current };
    if (queue.status === "failed" && queue.claim?.dispatching) return uncertain(receipt, current?.block ?? null);
  }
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

function recoverStored(receipt: Receipt): BurstCreateReceipt | null {
  try {
    // A receipt retains the original state path even if the effort configuration was changed or removed.
    const cfg = receipt.state ? { state: receipt.state.path, name: receipt.state.effort }
      : withCommandDeadline(Date.now() + 250, () => loadConfig(receipt.effort, { allowPath: false }));
    return recover(cfg, receipt);
  } catch {
    return null;
  }
}

function uncertain(
  receipt: Receipt,
  block: string | null | undefined = receipt.resources?.block ?? ("block" in receipt.outcome ? receipt.outcome.block : undefined),
): BurstCreateReceipt {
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
export async function submitBurst(
  params: BurstSubmission, signal?: AbortSignal, scheduleQueue?: BurstCreateContext["scheduleQueue"],
  report?: BurstCreateContext["report"], callerAware = false,
): Promise<BurstCreateReceipt> {
  const cli = "options" in params ? params : undefined;
  const legacy = cli ? undefined : params as EngineParams<"burst.create">;
  if (legacy) checkDependentPlacement(legacy);
  const { requestId, effort, task } = params;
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
      const outcome = recoverStored(current) ?? uncertain(current);
      journal.save({ ...current, outcome });
      return outcome;
    }

    let cfg: Bag | undefined;
    // Check a fresh caller under the request lock. A settled receipt remains valid after the caller closes.
    if (callerAware && cli) {
      signal?.throwIfAborted();
      if (cli.mode === "global")
        throw new EngineError("invalid_request", "Select an effort or a standing session before creating a burst.");
      if (cli.mode === "standing") await requireFreshBurstCaller(cli, () => loadBurstScope(cli));
      else cfg = await loadCallerBurstScope(cli);
      signal?.throwIfAborted();
    }

    const receipt = journal.create(requestId, effort, fingerprint, { phase: "pending" });
    journal.save(receipt);
    const pending: Pending = { phase: "pending" };
    const onResource: NonNullable<BurstCreateContext["onResource"]> = (resource) => {
      receipt.resources = { ...receipt.resources, ...resource };
      journal.save({ ...receipt, outcome: pending });
    };
    const onBlockChange: NonNullable<BurstCreateContext["onBlockChange"]> = (step, block, resources) => {
      const recordedBlock = step === "created" ? block : undefined;
      Object.assign(pending, { step, block: recordedBlock });
      receipt.resources = { ...receipt.resources, ...resources, block: recordedBlock };
      journal.save({ ...receipt, outcome: pending });
    };
    let outcome: BurstCreateReceipt;
    try {
      if (cli?.mode === "global") throw Error("Select an effort or a standing session before creating a burst.");
      if (cli?.mode === "standing") {
        if (standingName() !== effort) throw Error("The standing session changed. Select it again before launching.");
        const unlock = await holdEffortName(effort, signal);
        try {
          if (callerAware && standingName() !== effort)
            throw Error("The standing session changed. Select it again before launching.");
          cfg = standing();
        } finally { unlock?.(); }
      } else cfg ??= cli ? loadBurstScope(cli) : loadConfig(effort, { allowPath: false });
      receipt.state = { path: cfg.state, effort: cfg.name };
      journal.save(receipt);
      const options = cli ? { ...cli.options, prompt: task, brief: cli.brief?.source === "stdin" ? "-" : cli.brief?.source }
        : { ...legacy, prompt: task, skill: legacy?.skills, without_skill: legacy?.without, approved: true, from_orchestrator: !legacy?.after };
      outcome = await createBurst(cfg, options, {
        requestId, cwd: cli?.cwd ?? process.cwd(), callerBlock: cli?.block, actor: cli ? cli.by : "app",
        briefText: cli?.brief?.text, onResource, onBlockChange, signal, scheduleQueue, report,
      });
    } catch (error) {
      const interrupted = { ...receipt, outcome: pending };
      try {
        const recovered = cfg && recover(cfg, interrupted);
        receipt.resources = interrupted.resources;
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
  ["pending", "uncertain", "queued", "starting"].includes(record.outcome.phase)
  || (record.outcome.phase === "failed" && !!record.resources?.queue);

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
    const priorResources = JSON.stringify(record.resources);
    const proven = recoverStored(record);
    if (!proven) return receiptView(record, record.outcome.phase === "failed" ? record.outcome : uncertain(record));
    if (proven.phase !== record.outcome.phase || priorResources !== JSON.stringify(record.resources)) {
      const resources = { ...record.resources, ...("block" in proven && proven.block ? { block: proven.block } : {}) };
      journal.save({ ...record, resources, outcome: proven });
    }
    return receiptView(record, proven);
  } finally { release(); }
}
