import type { BlockDiff } from "./effort.ts";

export type BlockDiffParams = { effort: string; block: string; recorded?: boolean };

export type BlockDiffReason =
  | "invalid_target" | "wrong_host" | "effort_unavailable" | "block_unavailable" | "inventory_unavailable"
  | "checkout_unavailable" | "no_archived_pr" | "recorded_change_required" | "project_unavailable" | "jj_disabled"
  | "jj_ambiguous" | "tool_unavailable" | "timed_out" | "too_large" | "read_failed";

export type BlockDiffResult = { status: "ready"; diff: BlockDiff }
  | { status: "unavailable"; reason: BlockDiffReason; diff: BlockDiff };

export const validBlockDiffEffort = (value: unknown): value is string =>
  typeof value === "string" && /^(?!block:)[^@/\\\-\0][^@/\\\0]*$/.test(value);
