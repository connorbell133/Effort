// A row's pull request, as a mark. It is grey: the row's symbol and second line carry the status. Merged is a
// quiet purple, the one state the row's symbol does not show.
import { cn } from "../../lib/utils";

export type PullRequestState = "open" | "failed" | "ready" | "merged";

const LABEL: Record<PullRequestState, string> = {
  open: "Pull request open",
  failed: "Pull request checks failed",
  ready: "Pull request ready to merge",
  merged: "Pull request merged",
};

/** state null: no pull request, an empty slot of the same size so marks stay in a column. */
export function PullRequestMark({ state, className }: { state: PullRequestState | null; className?: string }) {
  const box = cn("size-3.5 shrink-0", className);
  if (state === null) return <span aria-hidden className={cn("inline-block", box)} />;
  const merged = state === "merged";
  return (
    <svg
      role="img"
      aria-label={LABEL[state]}
      data-state={state}
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn(merged ? "stroke-merged opacity-75" : "stroke-mark", box)}
    >
      <circle cx="18" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <path d={merged ? "M6 9a9 9 0 0 0 9 9" : "M13 6h3a2 2 0 0 1 2 2v7"} />
      <path d="M6 9v12" />
    </svg>
  );
}
