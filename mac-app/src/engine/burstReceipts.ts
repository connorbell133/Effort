import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BurstCreateReceipt } from "../shared/effort.ts";
import { checkDependentPlacement, EngineError, type EngineParams } from "../shared/engineProtocol.ts";
import { acquireLock, loadConfig, loadState, readJson, stateDir, writeJson, type Bag } from "./core.ts";
import { createBurst, type BurstCreateContext } from "./launch.ts";

export type BurstSubmission = EngineParams<"burst.create">;
type Pending = { phase: "pending"; step?: "creating" | "created" | "removed"; block?: string };
type Receipt = {
  version: 1;
  fingerprint: string;
  requestId: string;
  effort: string;
  outcome: Pending | BurstCreateReceipt;
};

export function burstFingerprint(params: BurstSubmission): string {
  const fields = Object.entries(params).sort(([a], [b]) => a.localeCompare(b));
  return createHash("sha256").update(JSON.stringify(Object.fromEntries(fields))).digest("hex");
}

function readReceipt(path: string): Receipt | null {
  try {
    const receipt = readJson(path) as Receipt;
    if (receipt.version !== 1) throw Error("This burst receipt uses an unsupported format.");
    return receipt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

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

/** A receipt exists before any external work. The request lock works across engine restarts and workers. */
export async function submitBurst(params: BurstSubmission, signal?: AbortSignal): Promise<BurstCreateReceipt> {
  checkDependentPlacement(params);
  const { requestId, effort, profile, repo, dir, base, name, parent, after, skills, without, task, actor } = params;
  const fingerprint = burstFingerprint(params);
  const directory = join(stateDir, "burst-receipts");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, requestId + ".json");
  const release = await acquireLock(path + ".lock", true);
  if (!release) {
    const current = readReceipt(path);
    if (current && current.fingerprint !== fingerprint)
      throw new EngineError("invalid_request", "This request ID was already used for different burst settings.");
    return { phase: "in_progress", effort, requestId, message: "The host is still handling this burst request." };
  }
  try {
    const current = readReceipt(path);
    if (current) {
      if (current.fingerprint !== fingerprint) throw new EngineError("invalid_request", "This request ID was already used for different burst settings.");
      if (!["pending", "uncertain"].includes(current.outcome.phase)) return current.outcome as BurstCreateReceipt;
      const outcome = recover(loadConfig(effort, { allowPath: false }), current) ?? uncertain(current);
      writeJson(path, { ...current, outcome });
      return outcome;
    }

    const receipt: Receipt = { version: 1, fingerprint, requestId, effort, outcome: { phase: "pending" } };
    writeJson(path, receipt);
    const pending: Pending = { phase: "pending" };
    const onBlockChange: NonNullable<BurstCreateContext["onBlockChange"]> = (step, block) => {
      Object.assign(pending, { step, block });
      writeJson(path, { ...receipt, outcome: pending });
    };
    let outcome: BurstCreateReceipt;
    let cfg: Bag | undefined;
    try {
      cfg = loadConfig(effort, { allowPath: false });
      outcome = await createBurst(cfg, {
        profile, repo, dir, base, name, parent, after, skill: skills, without_skill: without, prompt: task,
        approved: true, from_orchestrator: !after,
      }, { requestId, cwd: process.cwd(), actor: actor ?? "app", onBlockChange, signal });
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
    writeJson(path, { ...receipt, outcome });
    return outcome;
  } finally {
    release();
  }
}
