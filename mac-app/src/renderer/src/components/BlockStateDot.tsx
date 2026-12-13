import { cn } from "~/lib/utils";
import { STATUS_LABEL, type BlockStatus } from "../../../../../engine/node/src/shared/blockStatus";

/** Rex block state → dot colour (the sidebar folder dots' tones). */
export function StateDot({ state, className }: { state: string; className?: string }) {
  const tone =
    state === "working"
      ? "bg-info"
      : state === "blocked" || state === "asking"
        ? "bg-warning"
        : state === "done"
          ? "bg-success"
          : state === "exited"
            ? "bg-destructive"
            : "bg-muted-foreground/40";
  return <span aria-label={state} title={state} className={cn("inline-block size-1.5 shrink-0 rounded-full", tone, className)} />;
}

const STATUS_TONE: Record<BlockStatus, string> = {
  working: "bg-info",
  "needs-you": "bg-warning",
  unfinished: "bg-warning",
  done: "bg-success",
  accepted: "bg-success",
  exited: "bg-destructive",
  idle: "bg-muted-foreground/40",
};

/** A block's status (shared/blockStatus, the one every view reads) → the same dot. */
export function StatusDot({ status, className }: { status: BlockStatus; className?: string }) {
  const label = STATUS_LABEL[status];
  return <span aria-label={label} title={label} className={cn("inline-block size-1.5 shrink-0 rounded-full", STATUS_TONE[status], className)} />;
}
