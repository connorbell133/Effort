// Ported from t3code apps/web/src/components/sidebar/SidebarThreadRow.tsx: thread → block, only the "folder"
// row variant (cards, slim rows, search results, drag and drop, rename, snooze, settle, hover cards, provider
// stacks, terminals, issues and jump hints are dropped). The row surface, title and status slot are upstream's;
// the status comes from the Rex block state, and bursts nest one indent per level under their parent (capped,
// with a rail), showing their profile and PR; other blocks show their ports.
import {
  BotIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  MessageCircleQuestionIcon,
  ZapIcon,
  TerminalIcon,
} from "lucide-react";
import { memo, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";

import type { ActivityBlock, Block, InboxItem } from "../../shared/effort";
import { isBurst, rowPr } from "../../lib/blocks";
import { blockStatus, STATUS_LABEL } from "../../shared/blockStatus";
import { blockChip } from "../../shared/checkoutMap";
import { sentAt, useSeenVersion, visitedAt } from "../../lib/blockSeen";
import { sentPending, unreadCompletion } from "../../lib/blockSeen.logic";
import { useGT } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { prStatus } from "../PrStatusIcon.logic";
import { HarnessIcon, harnessName } from "../HarnessIcon";
import { RowContextMenu, RowMenuButton, type RowAction } from "./SidebarRowMenu";

const TOP_STATUS_ICONS = {
  working: CircleDashedIcon,
  input: MessageCircleQuestionIcon,
  failed: CircleAlertIcon,
  done: CircleCheckIcon,
} as const;

export function TopStatusIcon(props: { icon: keyof typeof TOP_STATUS_ICONS; className: string }) {
  const Icon = TOP_STATUS_ICONS[props.icon];
  return <Icon aria-hidden className={cn("shrink-0", props.className)} />;
}

type RowBlock = ActivityBlock & Partial<Pick<Block, "unfinished" | "verdict" | "prs" | "ports" | "harness" | "now" | "task" | "checkout" | "checkout_role" | "branch">>;

type TopStatus = { label: string; icon: keyof typeof TOP_STATUS_ICONS; className: string };

/**
 * The block's status (shared/blockStatus, the same one every view reads) → t3code's run status pill. `needsYou` is an
 * actionable inbox item for it (see `needsYou` in Sidebar.logic). Idle and read Done or Accepted return no icon;
 * sidebar rows still spell those states out.
 */
export function useBlockTopStatus(block: RowBlock, needsYou = false, report?: InboxItem): TopStatus | null {
  const gt = useGT();
  useSeenVersion();
  const status = blockStatus(block, { asks: needsYou, reported: !!report });
  // A just-sent message is pending until Rex actually reports work, and never hides a question.
  if (sentPending(block.since, sentAt(block.id), Date.now(), status))
    return { label: gt({ context: "thread status" })`Sent`, icon: "working", className: "text-info-foreground" };
  switch (status) {
    case "needs-you":
      return { label: gt`Needs you`, icon: "input", className: "text-warning-foreground" };
    case "working":
      return { label: gt({ context: "thread status" })`Working`, icon: "working", className: "text-info-foreground" };
    case "unfinished":
      return { label: gt`Unfinished`, icon: "failed", className: "text-warning-foreground" };
    case "exited":
      return { label: gt`Exited`, icon: "failed", className: "text-error-foreground" };
    case "done":
    case "accepted":
      return unreadCompletion(block, report, visitedAt(block.id, report))
        ? { label: gt({ context: "thread status" })`Unread`, icon: "done", className: "text-success-foreground" }
        : null;
    default:
      return null;
  }
}

/** Deeper bursts stop indenting here, so names keep their width. */
const MAX_INDENT = 4;

type SidebarThreadRowProps = {
  block: RowBlock;
  ownerLabel?: string;
  /** Nesting in its section: 0 at the top, 1 for a block another one started, and so on. */
  depth: number;
  /** Shown only because a block it started is: recedes like an idle row. */
  receded?: boolean;
  /** Has an inbox item, even when its state says otherwise. */
  needsYou?: boolean;
  report?: InboxItem;
  isActive: boolean;
  /** In the sidebar's multi-selection. */
  selected?: boolean;
  /** The folder row this row sits in. */
  navigationParent: string;
  /** A click or Enter; the event says whether it selects (cmd / shift) instead of opening. */
  onActivate: (event: MouseEvent | KeyboardEvent) => void;
  /** Its ⋯ and right-click menu. */
  actions?: readonly RowAction[];
};

export const SidebarThreadRow = memo(function SidebarThreadRow(props: SidebarThreadRowProps) {
  const { block } = props;
  const gt = useGT();
  const topStatus = useBlockTopStatus(block, props.needsYou, props.report);
  const workerStatus = blockStatus(block, { asks: !!props.needsYou, reported: !!props.report });
  const sent = topStatus?.icon === "working" && workerStatus !== "working";
  const statusLabel = topStatus?.icon === "done" ? STATUS_LABEL[workerStatus]
    : topStatus?.label ?? STATUS_LABEL[workerStatus];
  const statusDetail = sent ? gt`Sent · awaiting worker status`
    : workerStatus === "idle" ? gt`Idle · no completion reported`
    : topStatus?.icon === "done" ? `${statusLabel} · ${topStatus.label}` : statusLabel;
  const shouldRecede = ((block.state === "idle" && !props.needsYou && !sent) || !!props.receded) && !props.isActive;
  const rowSurfaceClassName = cn(
    "group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    props.isActive
      ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
      : props.selected
        ? "bg-sidebar-row-selected text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
        : shouldRecede
        ? "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
        : "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover",
  );
  const title = (
    <span
      className={cn(
        "min-w-12 flex-1 truncate text-start text-sm transition-opacity motion-reduce:transition-none",
        shouldRecede ? "font-normal" : "font-medium",
        shouldRecede &&
          "text-foreground/75 group-hover/sidebar-row:text-foreground group-focus-visible/sidebar-row:text-foreground",
      )}
    >
      {block.name}
    </span>
  );
  const burst = isBurst(block);
  const harness = burst && block.harness ? harnessName(block.harness) : null;
  const Icon = burst ? ZapIcon : block.role === "agent" || block.role === "orchestrator" ? BotIcon : TerminalIcon;
  const pr = burst ? rowPr(block) : undefined;
  const status = pr ? prStatus(pr) : null;
  const prLabel = pr && status ? `PR #${pr.n}, ${status.label}` : null;
  const indent = Math.min(props.depth, MAX_INDENT);
  // Its checkout (folder name, branch, writer or helper), as the dashboard's chip shows it.
  const chip = blockChip(block, undefined);
  const checkoutLabel = chip ? `checkout ${[chip.name, chip.branch, chip.role].filter(Boolean).join(" · ")}` : null;
  const actions = props.actions ?? [];

  return (
    <li
      data-thread-item={block.id}
      className="group/block-row relative list-none [content-visibility:auto] [contain-intrinsic-size:auto_--spacing(9)]"
    >
      <RowContextMenu actions={actions}>
      <div
        role="button"
        tabIndex={0}
        data-sidebar-row={block.id}
        data-sidebar-result
        data-sidebar-parent={props.navigationParent}
        aria-current={props.isActive ? "page" : undefined}
        aria-selected={props.selected || undefined}
        aria-label={`${block.name}${props.ownerLabel ? `, ${props.ownerLabel}` : ""}${harness ? `, ${harness}` : ""}, ${statusDetail}${prLabel ? `, ${prLabel}` : ""}${checkoutLabel ? `, ${checkoutLabel}` : ""}`}
        title={[block.name, props.ownerLabel, harness, statusDetail, block.now || block.task, prLabel, checkoutLabel].filter(Boolean).join(" · ")}
        data-testid="sidebar-row-folder"
        className={cn(rowSurfaceClassName, "flex h-9 items-center gap-2.5 px-2.5 ps-(--row-start) [-webkit-touch-callout:none]")}
        // Lines titles up with the folder name, past its chevron and icon; each nesting level indents once more.
        style={{ "--row-start": `${2.25 + indent * 0.875}rem` } as CSSProperties}
        onClick={props.onActivate}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            props.onActivate(event);
          }
        }}
      >
        {indent > 0 ? (
          // The rail of the block that started this one, under its title.
          <span aria-hidden className="absolute inset-y-0 start-[calc(var(--row-start)-0.5rem)] w-px bg-sidebar-border" />
        ) : null}
        <Icon aria-hidden strokeWidth={1.5} className="size-3 shrink-0 text-sidebar-muted-foreground/60" />
        {title}
        <span
          className={cn(
            "relative ml-auto flex h-6 min-w-0 shrink items-center justify-end gap-1.5 overflow-hidden text-xs tabular-nums text-sidebar-muted-foreground",
            // the ⋯ button takes this place while the row is hovered
            actions.length > 0 && "pointer-fine:group-hover/block-row:invisible pointer-fine:group-has-data-popup-open/block-row:invisible",
          )}
        >
          {props.ownerLabel ? <span className="min-w-0 max-w-24 truncate">{props.ownerLabel}</span> : null}
          {burst && !harness && !props.ownerLabel ? <span className="min-w-0 max-w-16 truncate">{block.profile}</span> : null}
          {pr ? <span className={cn("min-w-0 truncate font-mono", status?.color)}>#{pr.n}</span> : null}
          {!burst && !!block.ports?.length ? <span className="min-w-0 truncate font-mono">:{block.ports.join(" :")}</span> : null}
          {harness && block.harness ? (
            <span title={harness} className="inline-flex shrink-0 text-sidebar-muted-foreground/65 [&>svg]:fill-current">
              <HarnessIcon harness={block.harness} className="size-3" />
            </span>
          ) : null}
          <span title={statusDetail} className={cn("inline-flex shrink-0 items-center gap-1 whitespace-nowrap", topStatus?.className)}>
            {topStatus ? <TopStatusIcon icon={topStatus.icon} className={cn("size-3", topStatus.icon === "working" && "animate-[spin_3s_linear_infinite]")} /> : null}
            {statusLabel}
          </span>
        </span>
      </div>
      </RowContextMenu>
      <span className="absolute inset-y-0 end-1.5 flex items-center">
        <RowMenuButton actions={actions} label={`${block.name}: actions`} className="group-hover/block-row:opacity-100" />
      </span>
    </li>
  );
});
