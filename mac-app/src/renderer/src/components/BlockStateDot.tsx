import { cn } from "~/lib/utils";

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
