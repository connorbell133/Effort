import { CheckCircle2Icon, CircleDashedIcon, CircleIcon, GitMergeIcon, XCircleIcon } from "lucide-react";
import { cn } from "../lib/utils";
import type { prStatus } from "./PrStatusIcon.logic";

const icons = {
  merged: GitMergeIcon,
  closed: XCircleIcon,
  failed: XCircleIcon,
  pending: CircleDashedIcon,
  ready: CheckCircle2Icon,
  passed: CheckCircle2Icon,
  unknown: CircleIcon,
};

export function PrStatusIcon({ status, className }: { status: ReturnType<typeof prStatus>; className?: string }) {
  const Icon = icons[status.kind];
  return (
    <Icon
      aria-hidden
      className={cn(
        "size-4 shrink-0 text-muted-foreground",
        status.kind === "pending" && "motion-safe:animate-[spin_3s_linear_infinite]",
        status.color,
        className,
      )}
    />
  );
}
