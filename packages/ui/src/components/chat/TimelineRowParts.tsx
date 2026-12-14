// Ported from t3code apps/web/src/components/chat/TimelineRowParts.tsx: the timestamp-format setting and
// ActivityShimmerOverlay are dropped; times use the locale's short time.
import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const MESSAGE_HEADING_LEVEL = 3;

export function MessageAuthorHeading({ children }: { children: string }) {
  return <h3 className="sr-only select-none">{children}</h3>;
}

export const formatTimestamp = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const formatTimestampTooltip = (iso: string) =>
  new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "medium" });

export function TimelineRowTimestamp({
  createdAt,
  className,
  alwaysVisible = false,
}: {
  createdAt: string;
  className?: string;
  alwaysVisible?: boolean;
}) {
  return (
    <SharedTooltipTrigger
      holdPositionOnExit={!alwaysVisible}
      render={
        <span
          className={cn(
            "pointer-events-none absolute me-1 shrink-0 whitespace-nowrap rounded-md text-muted-foreground text-xs tabular-nums opacity-0 group-hover/timeline-row:pointer-events-auto group-hover/timeline-row:static group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:pointer-events-auto group-focus-within/timeline-row:static group-focus-within/timeline-row:opacity-100",
            alwaysVisible && "pointer-events-auto static opacity-100",
            className,
          )}
        />
      }
      label={formatTimestampTooltip(createdAt)}
    >
      {formatTimestamp(createdAt)}
    </SharedTooltipTrigger>
  );
}
