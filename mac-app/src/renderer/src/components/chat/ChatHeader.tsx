// Ported from t3code apps/web/src/components/chat/ChatHeader.tsx: renaming, the thread action menu, guest
// sharing, project favicon and parent-title collapsing are dropped. The breadcrumb (effort / parent / block)
// stays, with an Open in Rex button where t3code puts its header actions.
import { SquareArrowOutUpRightIcon } from "lucide-react";
import { memo, type ReactNode } from "react";

import { useGT } from "~/lib/i18n";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";

interface ChatHeaderProps {
  effortName: string;
  hostLabel: string;
  blockTitle: string;
  parentLink: { title: string; open: () => void } | null;
  onOpenEffort: () => void;
  onOpenInRex: (() => void) | null;
  rightPanelOpen: boolean;
  /** Shown after the effort in place of the block title: the orchestrator's Dashboard | Orchestrator toggle. */
  pageToggle?: ReactNode;
  /** Trailing badges, kept inside the space reserved for the panel toggle. */
  children?: ReactNode;
}

export const ChatHeader = memo(function ChatHeader({
  effortName,
  hostLabel,
  blockTitle,
  parentLink,
  onOpenEffort,
  onOpenInRex,
  rightPanelOpen,
  pageToggle,
  children,
}: ChatHeaderProps) {
  const gt = useGT();
  return (
    <div className={cn("flex min-w-0 flex-1 items-center gap-2 sm:gap-3", rightPanelOpen ? "pr-10" : "pr-10 sm:pr-24")}>
      <WorkspaceBreadcrumb ariaLabel={gt`Block breadcrumb`} className="flex-1 overflow-clip [overflow-clip-margin:2px]">
        {/* Phones keep the page toggle whole: the effort's name is in the sidebar. */}
        <WorkspaceBreadcrumbItem className={cn("shrink", pageToggle && "max-sm:hidden")}>
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                aria-label={gt`Open ${{ effort: effortName }}`}
                onClick={onOpenEffort}
                className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
            <WorkspaceBreadcrumbItem>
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
          <WorkspaceBreadcrumbItem current className="min-w-0 flex-1">
            <h2 className="sr-only">{blockTitle}</h2>
            {pageToggle}
          </WorkspaceBreadcrumbItem>
        ) : (
          <WorkspaceBreadcrumbItem current className="min-w-10 flex-1">
            <SharedTooltipTrigger render={<h2 aria-label={blockTitle} className="min-w-0" dir="auto" />} label={blockTitle}>
              <WorkspaceBreadcrumbText>{blockTitle}</WorkspaceBreadcrumbText>
            </SharedTooltipTrigger>
          </WorkspaceBreadcrumbItem>
        )}
      </WorkspaceBreadcrumb>
      {onOpenInRex ? (
        <Button
          size="xs"
          variant="ghost"
          className="shrink-0 [-webkit-app-region:no-drag]"
          onClick={onOpenInRex}
          aria-label={gt`Open in Rex`}
        >
          <SquareArrowOutUpRightIcon />
          {/* Phones keep the icon only, so the breadcrumb keeps its width. */}
          <span className="max-sm:hidden">{gt`Open in Rex`}</span>
        </Button>
      ) : null}
      {children}
    </div>
  );
});
