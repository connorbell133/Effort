// Ported from t3code apps/web/src/components/settings/EnvironmentRow.tsx: the row for one machine in a settings list.
import type { ReactNode } from "react";
import { ServerIcon } from "lucide-react";
import { cn } from "../../lib/utils";

export function EnvironmentRow({ label, subtitle, below, detail, dimmed = false, className, children }: {
  label: string;
  subtitle: ReactNode;
  below?: ReactNode;
  detail?: ReactNode;
  dimmed?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={cn("group/env-row grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2.5 sm:px-4", className)}>
      {/* Dim only identity, so the controls of a host that is down stay readable. */}
      <ServerIcon aria-hidden className={cn("size-4 text-muted-foreground", dimmed && "opacity-60")} />
      <div className={cn("min-w-0", dimmed && "opacity-60")}>
        <p className="truncate text-sm font-medium text-foreground">{label}</p>
        <div className="truncate text-xs text-muted-foreground">{subtitle}</div>
        {below}
      </div>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
      {detail ? <div className="col-span-2 col-start-2 min-w-0">{detail}</div> : null}
    </div>
  );
}
