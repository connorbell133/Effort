export type BlockDiffParams = { effort: string; block: string; recorded?: boolean };

export interface DiffFile {
  path: string;
  old_path: string | null;
  status: "added" | "deleted" | "modified" | "renamed";
  additions: number;
  deletions: number;
  binary: boolean;
  patch: string;
  truncated: boolean;
}

export interface BlockDiff {
  jj?: { projectKey: string; enabled: boolean; colocated: boolean };
  comparison?: string;
  source: "checkout" | "jj" | "pr" | null;
  base: string | null;
  branch: string | null;
  files: DiffFile[];
  note: string | null;
}

export type BlockDiffReason =
  | "invalid_target" | "wrong_host" | "effort_unavailable" | "block_unavailable" | "inventory_unavailable"
  | "checkout_unavailable" | "no_archived_pr" | "recorded_change_required" | "project_unavailable" | "jj_disabled"
  | "jj_ambiguous" | "tool_unavailable" | "timed_out" | "too_large" | "read_failed";

export type BlockDiffResult = { status: "ready"; diff: BlockDiff }
  | { status: "unavailable"; reason: BlockDiffReason; diff: BlockDiff };
