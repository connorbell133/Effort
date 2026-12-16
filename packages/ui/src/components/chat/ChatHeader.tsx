// Ported from t3code apps/web/src/components/chat/ChatHeader.tsx: renaming, the thread action menu, guest
// sharing, project favicon and parent-title collapsing are dropped. The breadcrumb (effort / parent / block)
// stays, with an Open in Rex button where t3code puts its header actions.
import { RexIcon } from "../RexIcon";
import { CopyIcon } from "lucide-react";
import { memo, type ReactNode } from "react";

import { useGT } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { HarnessIcon, harnessName } from "../HarnessIcon";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";

/** An effort or parent segment: shrinks long before the current block does, but never below a few letters. */
const EARLIER_SEGMENT = "min-w-10 shrink-[1000]";
/**
 * The current block: as wide as its name, but never past the room the earlier segments need at their narrowest (each
 * takes 2.5rem, a separator and two gaps: 4.5rem). It never goes under 6rem either: when even that leaves the earlier
 * segments too little, the breadcrumb overflows at its start (it is end-aligned), so the effort is what gets cut, never
 * the block (EFT-340: at 200 % text a fixed 9rem reserve took the block title's whole width).
 */
const currentSegment = (earlier: 1 | 2) =>
  earlier === 1
    ? "min-w-0 shrink-0 max-w-[max(calc(100%_-_4.5rem),min(100%,6rem))]"
    : "min-w-0 shrink-0 max-w-[max(calc(100%_-_9rem),min(100%,6rem))]";

interface ChatHeaderProps {
  effortName: string;
  hostLabel: string;
  blockTitle: string;
  harness: string | null;
  parentLink: { title: string; open: () => void } | null;
  onOpenEffort: () => void;
  onOpenInRex: (() => void) | null;
  rightPanelOpen: boolean;
  /** Shown after the effort in place of the block title: the orchestrator's Dashboard | Orchestrator toggle. */
  pageToggle?: ReactNode;
  /** The project lead's full Rex block ID, copied without showing identifiers in its header. */
  teamLeadId?: string;
  /** Trailing badges, kept inside the space reserved for the panel toggle. */
  children?: ReactNode;
}

export const ChatHeader = memo(function ChatHeader({
  effortName,
  hostLabel,
  blockTitle,
  harness,
  parentLink,
  onOpenEffort,
  onOpenInRex,
  rightPanelOpen,
  pageToggle,
  teamLeadId,
  children,
}: ChatHeaderProps) {
  const gt = useGT();
  const name = harness ? harnessName(harness) : null;
  const harnessLabel = harness && name ? (
    <span className="inline-flex min-w-6 max-w-1/2 shrink-[1000] items-center gap-1 overflow-hidden text-xs font-normal text-muted-foreground" title={name}>
      <span aria-hidden="true">·</span>
      <span aria-hidden="true" className="inline-flex shrink-0 [&>svg]:fill-current">
        <HarnessIcon harness={harness} className="size-3" />
      </span>
      <span className="truncate">{name}</span>
    </span>
  ) : null;
  return (
    <div className={cn("flex min-w-0 flex-1 items-center gap-2 sm:gap-3", rightPanelOpen ? "pr-10" : "pr-10 sm:pr-24")}>
      {teamLeadId ? (
        <div className="flex min-w-0 flex-1 items-center gap-1 [-webkit-app-region:no-drag]">
          <h2 className="truncate text-sm font-medium">{blockTitle}</h2>
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Copy team lead block ID"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(teamLeadId);
                    toastManager.add({ type: "success", title: "Copied the block id" });
                  } catch (error) {
                    toastManager.add({ type: "error", title: "Could not copy", description: errorText(error) });
                  }
                }}
              />
            }
            label="Copy team lead block ID"
          >
            <CopyIcon className="size-3" />
          </SharedTooltipTrigger>
          {harnessLabel}
        </div>
      ) : (
      // The breadcrumb takes the room it needs before the trailing chips (they shrink with weights so large that the
      // breadcrumb loses no sliver, and no ellipsis); inside it, the effort and parent give way first (to a few
      // letters each) so the current block reads whole. Each keeps its full name in its tooltip and label.
      <WorkspaceBreadcrumb ariaLabel={gt`Block breadcrumb`} className="flex-auto overflow-clip [overflow-clip-margin:2px] [&>ol]:justify-end">
        {/* Phones keep the page toggle whole: the effort's name is in the sidebar. */}
        <WorkspaceBreadcrumbItem className={cn(EARLIER_SEGMENT, pageToggle && "max-sm:hidden")}>
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                aria-label={gt`Open ${{ effort: effortName }}`}
                onClick={onOpenEffort}
                className="inline-flex min-h-6 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
            label={`${effortName} · ${hostLabel}`}
          >
            <WorkspaceBreadcrumbText>{effortName}</WorkspaceBreadcrumbText>
          </SharedTooltipTrigger>
        </WorkspaceBreadcrumbItem>
        {pageToggle ? null : (
          <WorkspaceBreadcrumbSeparator>
            <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
          </WorkspaceBreadcrumbSeparator>
        )}
        {parentLink ? (
          <>
            <WorkspaceBreadcrumbItem className={EARLIER_SEGMENT}>
              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`Open parent block: ${{ title: parentLink.title }}`}
                    onClick={parentLink.open}
                    className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
                label={parentLink.title}
              >
                <WorkspaceBreadcrumbText>{parentLink.title}</WorkspaceBreadcrumbText>
              </SharedTooltipTrigger>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
          </>
        ) : null}
        {pageToggle ? (
          <WorkspaceBreadcrumbItem current className="min-w-0 flex-1 gap-1.5">
            <h2 className="sr-only">{blockTitle}</h2>
            {pageToggle}
            {harnessLabel}
          </WorkspaceBreadcrumbItem>
        ) : (
          // Shrink weights alone still take a sliver off the title (and an ellipsis with it), so it does not shrink:
          // it is as wide as its name, capped to leave the earlier segments (and the harness mark) their few letters.
          <WorkspaceBreadcrumbItem current className={cn("grow gap-1.5", currentSegment(parentLink ? 2 : 1))}>
            <SharedTooltipTrigger render={<h2 aria-label={blockTitle} className={cn("min-w-0 shrink-0", harnessLabel ? "max-w-[calc(100%_-_2rem)]" : "max-w-full")} dir="auto" />} label={blockTitle}>
              <WorkspaceBreadcrumbText>{blockTitle}</WorkspaceBreadcrumbText>
            </SharedTooltipTrigger>
            {harnessLabel}
          </WorkspaceBreadcrumbItem>
        )}
      </WorkspaceBreadcrumb>
      )}
      {onOpenInRex ? (
        <SharedTooltipTrigger
          label={gt`Open in Rex`}
          render={<Button size="icon-xs" variant="ghost" className="shrink-0 [-webkit-app-region:no-drag]"
            onClick={onOpenInRex} aria-label={gt`Open in Rex`} />}
        >
          <RexIcon />
        </SharedTooltipTrigger>
      ) : null}
      {children}
    </div>
  );
});
