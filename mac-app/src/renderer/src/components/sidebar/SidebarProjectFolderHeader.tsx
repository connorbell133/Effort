// Ported from t3code apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx: project → effort. The
// favicon is t3code's ProjectMonogram; the dot reads the effort summary (needs you, problems, live bursts)
// instead of thread shells; the new-thread button and context menu are dropped.
import { ChevronDownIcon } from "lucide-react";
import { memo } from "react";

import type { EffortSummary } from "../../../../shared/effort";
import { msg, useMessages } from "~/lib/i18n";
import { cn } from "~/lib/utils";
import { effortIconColor } from "../../projectIconColors";
import { RowContextMenu, RowMenuButton, type RowAction } from "./SidebarRowMenu";
import { ProjectMonogram } from "../ProjectMonogram";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, has problems`,
  unread: msg({ context: "project folder status, read after its name" })`, done`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
} as const;

export function resolveEffortFolderDot(effort: EffortSummary): keyof typeof FOLDER_DOT_CLASS_NAME | null {
  if (effort.needs_you > 0) return "attention";
  if (effort.problems.length > 0) return "failed";
  if (effort.live_bursts > 0) return "working";
  return null;
}

/** The folder's sidebar tree row; its block rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

/**
 * An effort folder in the sidebar. It reads like a shelf header: a trailing count and chevron, with
 * the count only while closed and a status dot whenever the effort needs you.
 */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  effort: EffortSummary;
  collapsed: boolean;
  /** The effort's dashboard is the open page. */
  active?: boolean;
  /** Blocks the folder hides while closed (the live bursts when its board is not loaded). */
  hiddenCount: number;
  onToggle: (effort: EffortSummary) => void;
  /** Its ⋯ and right-click menu. */
  actions?: readonly RowAction[];
}) {
  const m = useMessages();
  const { effort, collapsed, hiddenCount } = props;
  const rowId = sidebarFolderRowId(`${effort.host}:${effort.name}`);
  const dot = resolveEffortFolderDot(effort);
  const hasCount = collapsed && hiddenCount > 0;
  const actions = props.actions ?? [];
  return (
    <li
      data-testid="sidebar-project-folder"
      className="group/project-folder relative mt-2 list-none first:mt-0"
    >
      <RowContextMenu actions={actions}>
      <button
        type="button"
        data-sidebar-row={rowId}
        aria-expanded={!collapsed}
        aria-current={props.active ? "page" : undefined}
        title={effort.problems.join("\n") || undefined}
        onClick={() => props.onToggle(effort)}
        className={cn(
          "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.active && "bg-sidebar-row-active light:ring-1 light:ring-inset light:ring-sidebar-border/70",
          "[-webkit-touch-callout:none] select-none",
          actions.length > 0 && "pointer-fine:pe-9",
        )}
      >
        <ProjectMonogram
          text={effort.session.slice(0, 1).toUpperCase()}
          color={effortIconColor(effort.name)}
          className={cn("size-4 shrink-0", !effort.live && "opacity-50 grayscale")}
        />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90",
            !effort.live && "text-sidebar-muted-foreground",
          )}
        >
          {effort.session}
        </span>
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {hasCount ? (
          <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground">
            {hiddenCount}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      </RowContextMenu>
      <span className="absolute inset-y-0 end-1.5 flex items-center">
        <RowMenuButton actions={actions} label={`${effort.session}: actions`} className="group-hover/project-folder:opacity-100" />
      </span>
    </li>
  );
});
