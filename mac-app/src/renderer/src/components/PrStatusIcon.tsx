import { CheckCircle2Icon, CircleDashedIcon, CircleIcon, GitMergeIcon, XCircleIcon } from "lucide-react";
import type { PR } from "../../../shared/effort";
import { cn } from "~/lib/utils";

export function PrStatusIcon({ pr, className }: { pr: PR; className?: string }) {
  const c = cn("size-4 shrink-0 text-muted-foreground", className);
  if (pr.state === "merged") return <GitMergeIcon aria-label="merged" className={cn(c, "text-violet-500")} />;
  if (pr.state === "closed") return <XCircleIcon aria-label="closed" className={c} />;
  if (pr.ci === "pass") return <CheckCircle2Icon aria-label="CI passed" className={cn(c, "text-success")} />;
  if (pr.ci === "fail") return <XCircleIcon aria-label="CI failed" className={cn(c, "text-destructive")} />;
  if (pr.ci === "pending")
    return <CircleDashedIcon aria-label="CI pending" className={cn(c, "animate-[spin_3s_linear_infinite] text-warning")} />;
  return <CircleIcon aria-label="no CI" className={c} />;
}
