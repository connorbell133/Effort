// Ported from t3code apps/web/src/components/NoActiveThreadState.tsx: "thread" reads "effort" here.
import type { ReactNode } from "react";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { isElectron } from "../env";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoActiveThreadState({
  action,
  title = "Pick an effort",
  description = "Select an effort in the sidebar to open its dashboard.",
  header = "No active effort",
  note,
}: {
  action?: ReactNode;
  title?: string;
  description?: string;
  /** The header's text: the session the page was opened in, when there is one. */
  header?: string;
  /** A plain line beside the header, such as why a plain Rex session has no effort. */
  note?: string | null;
}) {
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          {isElectron ? (
            <span className="flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground/50">
              <span className="truncate">{header}</span>
              {note ? <span className="truncate">{note}</span> : null}
            </span>
          ) : (
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-sm font-medium text-foreground md:text-muted-foreground/60">{header}</span>
              {note ? <span className="truncate text-xs text-muted-foreground">{note}</span> : null}
            </div>
          )}
        </WorkspacePageHeader>

        <Empty className="flex-1">
          <div className="w-full max-w-lg px-8 py-12">
            <EmptyHeader className="max-w-none">
              <EmptyTitle>{title}</EmptyTitle>
              <EmptyDescription>{description}</EmptyDescription>
              {action}
            </EmptyHeader>
          </div>
        </Empty>
      </div>
    </SidebarInset>
  );
}
