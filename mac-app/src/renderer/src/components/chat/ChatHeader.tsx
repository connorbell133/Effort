// Ported from t3code apps/web/src/components/chat/ChatHeader.tsx: renaming, the thread action menu, guest
// sharing, project favicon and parent-title collapsing are dropped. The breadcrumb (effort / parent / block)
// stays, with an Open in Rex button where t3code puts its header actions.
import blackOutline from "../../assets/logo-outline-black.svg?no-inline";
import whiteOutline from "../../assets/logo-outline-white.svg?no-inline";
import { CopyIcon } from "lucide-react";
import { memo, type ReactNode } from "react";

import { useGT } from "~/lib/i18n";
import { cn } from "~/lib/utils";
import { HarnessIcon, harnessName } from "../HarnessIcon";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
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
    <span className="inline-flex min-w-0 max-w-1/2 shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground" title={name}>
      <span aria-hidden="true">·</span>
      <span aria-hidden="true" className="inline-flex [&>svg]:fill-current">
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
                    toastManager.add({ type: "error", title: "Could not copy", description: String(error) });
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
      <WorkspaceBreadcrumb ariaLabel={gt`Block breadcrumb`} className="flex-1 overflow-clip [overflow-clip-margin:2px]">
        {/* Phones keep the page toggle whole: the effort's name is in the sidebar. */}
        <WorkspaceBreadcrumbItem className={cn("shrink", harnessLabel && "max-w-1/5", pageToggle && "max-sm:hidden")}>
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
            <WorkspaceBreadcrumbItem className={harnessLabel ? "max-w-1/5 shrink" : undefined}>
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
          <WorkspaceBreadcrumbItem current className="min-w-0 flex-1 gap-1.5">
            <SharedTooltipTrigger render={<h2 aria-label={blockTitle} className="min-w-0" dir="auto" />} label={blockTitle}>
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
          <span aria-hidden className="size-4 shrink-0">
            <img src={blackOutline} alt="" className="size-full dark:hidden" />
            <img src={whiteOutline} alt="" className="hidden size-full dark:block" />
          </span>
        </SharedTooltipTrigger>
      ) : null}
      {children}
    </div>
  );
});
