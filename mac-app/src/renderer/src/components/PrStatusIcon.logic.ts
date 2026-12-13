import type { PR } from "../../../../../engine/node/src/shared/effort.ts";

type StatusFields = Pick<PR, "state"> & Partial<Pick<PR, "ci" | "review" | "draft" | "merge_ready">>;

type PrStatus = {
  kind: "merged" | "closed" | "failed" | "pending" | "ready" | "passed" | "unknown";
  label: string;
  color?: string;
};

export function prStatus(pr: StatusFields): PrStatus {
  if (pr.state === "merged")
    return { kind: "merged", label: "Merged", color: "text-violet-700 dark:text-violet-400" };
  if (pr.state === "closed") return { kind: "closed", label: "Closed without merging" };
  if (pr.state === "open") {
    if (pr.review === "changes requested" || pr.ci === "fail") {
      const label = pr.review === "changes requested"
        ? (pr.ci === "fail" ? "Changes requested and CI failed" : "Changes requested")
        : "CI failed";
      return { kind: "failed", label, color: "text-destructive-foreground" };
    }
    if (pr.ci === "pending")
      return { kind: "pending", label: "CI queued or running", color: "text-orange-700 dark:text-orange-400" };
    if (pr.draft) return { kind: "unknown", label: "Draft pull request" };
    if (pr.merge_ready)
      return { kind: "ready", label: "Ready to merge", color: "text-success-foreground" };
    if (pr.ci === "pass") return { kind: "passed", label: "CI passed · Merge readiness unconfirmed" };
  }
  return { kind: "unknown", label: "Merge readiness unknown" };
}
