// Shared project and effort folder row, using the original sidebar monogram, status, density and actions.
import { ChevronDownIcon, CircleHelpIcon, MailIcon } from "lucide-react";
import { memo, type ReactNode } from "react";

import type { AttentionSummary } from "../../lib/notifications.logic";
import { msg, useMessages } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { effortIconColor } from "../../projectIconColors";
import { RowContextMenu, RowMenuButton, type RowAction } from "./SidebarRowMenu";
import { ProjectMonogram } from "../ProjectMonogram";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
  gone: "bg-muted-foreground/50",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, has problems`,
  unread: msg({ context: "project folder status, read after its name" })`, unread completions`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
  gone: msg({ context: "project folder status, read after its name" })`, session gone`,
} as const;

/** The folder's sidebar tree row; its block rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

/**
 * An effort folder in the sidebar. It reads like a shelf header: a trailing count and chevron, with
 * counts for closed folders and destination leaves, with separate actionable and unread indicators.
 */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  title: string;
  rowId: string;
  colorKey?: string;
  icon?: ReactNode;
  parentRowId?: string;
  live?: boolean;
  dot?: keyof typeof FOLDER_DOT_CLASS_NAME | null;
  problems?: readonly string[];
  /** The dot's tooltip: why it shows (a gone session's reason, its problems). */
  dotTitle?: string;
  summary?: AttentionSummary;
  collapsed: boolean;
  /** The effort's dashboard is the open page. */
  active?: boolean;
  /** Blocks the folder hides while closed (the live bursts when its board is not loaded). */
  hiddenCount: number;
  onToggle?: () => void;
  onOpen: () => void;
  disabled?: boolean;
  /** Its ⋯ and right-click menu. */
  actions?: readonly RowAction[];
}) {
  const m = useMessages();
  const { title, rowId, collapsed, hiddenCount, dot } = props;
  const actions = props.actions ?? [];
  const showSummary = collapsed || !props.onToggle;
  const hasSummary = showSummary && !!(props.summary?.actionable || props.summary?.unread);
  const hasCount = collapsed && hiddenCount > 0 && !hasSummary;
  const countLabel = showSummary && props.summary
    ? [props.summary.actionable ? `${props.summary.actionable} needs you` : "", props.summary.unread ? `${props.summary.unread} unread completions` : ""].filter(Boolean).join(", ")
    : "";
  return (
    <li
      data-testid="sidebar-project-folder"
      className="group/project-folder relative mt-2 list-none first:mt-0"
    >
      <RowContextMenu actions={actions}>
      <button
        type="button"
        data-sidebar-row={rowId}
        data-sidebar-result
        data-sidebar-parent={props.parentRowId}
        disabled={props.disabled}
        aria-current={props.active ? "page" : undefined}
        aria-label={`${title}${dot ? m(FOLDER_DOT_LABEL[dot]) : ""}${countLabel ? `, ${countLabel}` : ""}`}
        title={props.problems?.join("\n") || undefined}
        onClick={props.onOpen}
        className={cn(
          "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.active && "bg-sidebar-row-active light:ring-1 light:ring-inset light:ring-sidebar-border/70",
          "[-webkit-touch-callout:none] select-none",
          props.onToggle && "pe-9",
          actions.length > 0 && (props.onToggle ? "pointer-fine:pe-16" : "pointer-fine:pe-9"),
          props.disabled && "opacity-50 cursor-wait",
        )}
      >
        {props.icon ?? <ProjectMonogram
          text={title.slice(0, 1).toUpperCase()}
          color={effortIconColor(props.colorKey ?? rowId)}
          className={cn("size-4 shrink-0", props.live === false && "opacity-50 grayscale")}
        />}
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90",
            props.live === false && "text-sidebar-muted-foreground",
          )}
        >
          {title}
        </span>
        {dot && (!hasSummary || dot === "failed") ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}
            title={props.dotTitle ?? (dot === "failed" ? props.problems?.join("\n") : undefined)}>
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {showSummary && props.summary?.actionable ? (
          <span title={`${props.summary.actionable} needs you`} aria-label={`${props.summary.actionable} needs you`}
            className="flex shrink-0 items-center gap-1 text-xs tabular-nums text-warning-foreground">
            <CircleHelpIcon aria-hidden className="size-3" />{props.summary.actionable}
          </span>
        ) : null}
        {showSummary && props.summary?.unread ? (
          <span title={`${props.summary.unread} unread completions`} aria-label={`${props.summary.unread} unread completions`}
            className="flex shrink-0 items-center gap-1 text-xs tabular-nums text-success-foreground">
            <MailIcon aria-hidden className="size-3" />{props.summary.unread}
          </span>
        ) : null}
        {hasCount ? (
          <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground">
            {hiddenCount}
          </span>
        ) : null}
      </button>
      </RowContextMenu>
      <span className="absolute inset-y-0 end-1.5 flex items-center">
        {props.onToggle ? (
          <button
            type="button"
            aria-label={`${collapsed ? "Expand" : "Collapse"} ${title}`}
            aria-expanded={!collapsed}
            onClick={props.onToggle}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronDownIcon aria-hidden className={cn("size-3 transition-transform", collapsed && "-rotate-90")} />
          </button>
        ) : null}
        <RowMenuButton actions={actions} label={`${title}: actions`} className="group-hover/project-folder:opacity-100" />
      </span>
    </li>
  );
});
