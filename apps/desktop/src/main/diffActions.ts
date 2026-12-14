import type { BlockDiff } from "@effort/ui/bridge";
import { engineRequired } from "./engineRequired.ts";
import type { viaServe as readFromEngine } from "./rexConnection.ts";

export function createDiffAction(viaServe: typeof readFromEngine) {
  return async function blockDiff(effort: string, block: string, recorded?: boolean): Promise<BlockDiff> {
    // A routed call arrives with host-local IDs. Direct and forwarded HTTP callers can only name this host.
    if (typeof effort !== "string" || !/^(?!block:)[^@/\\\-\0][^@/\\\0]*$/.test(effort)
      || typeof block !== "string" || !/^block:[\w-]{1,64}$/.test(block)
      || (recorded !== undefined && typeof recorded !== "boolean"))
      throw Error("diff: an effort and exact block id on this host, with an optional Recorded @ flag");
    const result = await viaServe("block.diff", { effort, block, recorded }, engineRequired, "compatibility");
    if (result.status === "unavailable" && result.reason === "block_unavailable")
      throw Error("no block " + block + " in " + effort);
    // Show a PR failure as an unavailable note. The checkout sources drive the comparison selector.
    return result.status === "unavailable" && result.diff.source === "pr"
      ? { ...result.diff, source: null }
      : result.diff;
  };
}
