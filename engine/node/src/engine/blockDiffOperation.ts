import { type EngineOperation, type EngineParams } from "../shared/engineProtocol.ts";
import type { BlockDiff } from "../shared/effort.ts";
import { BLOCK_DIFF_TIMEOUT, prepareBlockDiff, readArchivedBlockDiff, type PreparedBlockDiff } from "./blockDiff.ts";
import { Admission, WAIT_SHARE } from "./admission.ts";
import { withCommandDeadline } from "./commandDeadline.ts";

export function runWorkflowOperation(op: EngineOperation, params: EngineParams<"block.diff">) {
  if (op !== "block.diff") throw Error("Unknown block diff operation.");
  return prepareBlockDiff(params);
}

export function createBlockDiffOperation(
  scopeDiff: (params: EngineParams<"block.diff">, signal: AbortSignal) => Promise<PreparedBlockDiff>,
) {
  const cache = new Map<string, Pick<BlockDiff, "files" | "note"> & { at: number }>();
  // Pull request reads past the bound wait their turn.
  const reads = new Admission("reading pull request diffs", 4);

  return async (params: EngineParams<"block.diff">, signal: AbortSignal) => {
    const arrived = Date.now();
    const deadline = arrived + BLOCK_DIFF_TIMEOUT;
    const prepared = await scopeDiff(params, signal);
    if (!("archivedPr" in prepared)) return prepared;
    signal.throwIfAborted();

    // Archive membership is resolved afresh before a hit. Retain only patch data, never the block's binding.
    const { archivedPr: pr } = prepared;
    const key = JSON.stringify([pr.repo, pr.base, pr.n, pr.state]);
    const cached = cache.get(key);
    if (cached && (pr.state === "closed" || pr.state === "merged" || Date.now() - cached.at < 60_000)) {
      cache.delete(key);
      cache.set(key, cached);
      return { status: "ready" as const, diff: {
        source: "pr" as const, base: pr.base, branch: pr.branch, files: cached.files, note: cached.note,
      } };
    }
    const slot = await reads.acquire({ waitUntil: arrived + BLOCK_DIFF_TIMEOUT * WAIT_SHARE, signal });
    try {
      const result = await withCommandDeadline(deadline, () => readArchivedBlockDiff(pr, signal));
      if (result.status === "ready") {
        cache.delete(key);
        cache.set(key, { files: result.diff.files, note: result.diff.note, at: Date.now() });
        if (cache.size > 12) cache.delete(cache.keys().next().value!);
      }
      return result;
    } finally {
      slot.release();
    }
  };
}
