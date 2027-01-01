// A labelled 4px meter on one line: context left, or a usage limit.
import { cn } from "../../lib/utils";

/** fill: 0 to 100. low: amber, for something that is running out. */
export function Meter({ label, value, fill, low = false, className }: { label: string; value: string; fill: number; low?: boolean; className?: string }) {
  const percent = Math.min(100, Math.max(0, fill));
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={value}
      className={cn("flex h-(--size-control) items-center gap-(--space-pad) px-(--space-pad)", className)}
    >
      <span className="w-14 shrink-0 text-row leading-5 text-body">{label}</span>
      <span className="flex h-1 flex-1 rounded-full bg-idle">
        <span className={cn("h-1 rounded-full", low ? "bg-needs-you" : "bg-text")} style={{ width: `${percent}%` }} />
      </span>
      <span className={cn("w-19 shrink-0 text-right text-menu leading-5", low ? "text-needs-you" : "text-text")}>{value}</span>
    </div>
  );
}
