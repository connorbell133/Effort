// Ported from t3code apps/web/src/components/RightPanelTabs.tsx: surfaces are four fixed tabs (Inbox, Work, Blocks,
// Bursts). Dropped: surface kinds (browser, terminal, diff, files, devices, side chats, PR surfaces), the add-surface
// menu and empty state, closing, drag-reorder, multi-select, context menus, renaming, audio, tab scroll buttons and
// keyboard shortcuts. A tab may close (t3code's PanelTabCloseButton): the File tab.
import { type ComponentType, type ReactNode, useEffect, useRef } from "react";

import { useGT } from "../lib/i18n";
import { isElectron } from "../env";
import type { PreviewPanelInlineSize } from "../hooks/usePreviewPanelInlineSize";
import { cn } from "../lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../workspaceTitlebar";
import { PanelTabCloseButton } from "./ui/panel-tab-close-button";
import { PreviewPanelShell } from "./preview/PreviewPanelShell";
import { ScrollArea } from "./ui/scroll-area";

export interface RightPanelTab {
  readonly id: string;
  readonly title: string;
  readonly icon: ComponentType<{ className?: string }>;
  /** Shown after the title; 0 and undefined show nothing. */
  readonly count?: number;
  /** Marks the count as needing attention (asks waiting). */
  readonly attention?: boolean;
  /** A closable tab (an open file): its icon turns into × on hover. */
  readonly onClose?: () => void;
}

export interface RightPanelTabsProps {
  readonly mode: "inline" | "sheet";
  readonly maximized?: boolean;
  readonly open?: boolean;
  readonly inlineSize?: PreviewPanelInlineSize;
  readonly widthStorageKey?: string;
  readonly defaultWidth?: number;
  readonly layoutControls?: ReactNode;
  readonly tabs: ReadonlyArray<RightPanelTab>;
  readonly activeTabId: string;
  readonly onActivate: (tabId: string) => void;
  readonly children: ReactNode;
}

function RightPanelTabButton(props: { tab: RightPanelTab; active: boolean; ownsDesktopTitleBar: boolean; onActivate: () => void }) {
  const { tab } = props;
  const Icon = tab.icon;

  return (
    <div
      data-active-tab={props.active}
      title={tab.title}
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onActivate();
      }}
      className={cn(
        "cursor-pointer group/tab relative isolate flex h-6 scroll-mx-6 shrink-0 items-center gap-0.5 rounded-md pr-2 pl-1.5 text-xs",
        props.active ? "max-w-36" : "max-w-24", // an open file's name gives way to the tab that is open
        props.ownsDesktopTitleBar && "[-webkit-app-region:no-drag]",
        props.active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {tab.onClose ? (
        <PanelTabCloseButton label={`Close ${tab.title}`} onClick={tab.onClose}>
          <Icon className="size-3" />
        </PanelTabCloseButton>
      ) : (
        <span className="pointer-events-none relative flex size-4 shrink-0 items-center justify-center">
          {/* a click goes through to the tab button behind it */}
          <Icon className="size-3" />
        </span>
      )}
      <button
        type="button"
        role="tab"
        aria-selected={props.active}
        className="cursor-pointer flex min-w-0 items-center gap-1 before:absolute before:inset-0 before:-z-10 before:rounded-md"
        onClick={props.onActivate}
      >
        {/* The icon and count say it; the name shows on the open tab, on a file's, and on hover. */}
        <span className={props.active || tab.onClose ? "truncate" : "sr-only"}>{tab.title}</span>
        {tab.count ? (
          <span
            className={cn(
              "shrink-0 text-3xs tabular-nums",
              tab.attention ? "font-medium text-warning-foreground" : "text-muted-foreground",
            )}
          >
            {tab.count}
          </span>
        ) : null}
      </button>
    </div>
  );
}

export function RightPanelTabs(props: RightPanelTabsProps) {
  const gt = useGT();
  const ownsDesktopTitleBar = isElectron && props.mode === "inline";
  const active = props.tabs.find((tab) => tab.id === props.activeTabId);
  // The strip scrolls when the tabs overflow (Changes is the fifth): bring the open tab into view, also as a sheet opens.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector("[data-active-tab=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [props.activeTabId, props.open, props.tabs.length]);

  return (
    <PreviewPanelShell
      workspaceArea
      workspaceLabel={active ? gt`Workspace panel: ${{ title: active.title }}` : gt`Workspace panel`}
      mode={props.mode}
      {...(props.maximized !== undefined ? { maximized: props.maximized } : {})}
      {...(props.open !== undefined ? { open: props.open } : {})}
      {...(props.widthStorageKey !== undefined ? { widthStorageKey: props.widthStorageKey } : {})}
      {...(props.defaultWidth !== undefined ? { defaultWidth: props.defaultWidth } : {})}
      {...(props.inlineSize ? { inlineSize: props.inlineSize } : {})}
    >
      <div
        className={cn(
          "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 pl-2",
          // t3code reserves pr-28 for the fixed panel controls; ChatView's slot holds one toggle.
          props.mode === "inline" && !props.layoutControls ? "pr-10" : "pr-3",
          ownsDesktopTitleBar && "drag-region",
          ownsDesktopTitleBar && "wco:pr-(--workspace-native-controls-inset)",
          props.mode === "inline" && props.maximized && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        )}
        data-right-panel-tabbar
      >
        <div className="flex h-full min-w-0 flex-1 items-center gap-1">
          <ScrollArea radius="none" hideScrollbars scrollFade className="min-w-0 flex-1" data-right-panel-tab-list>
            <div ref={listRef} role="tablist" className="flex h-full w-max min-w-full items-center gap-1">
              {props.tabs.map((tab) => (
                <RightPanelTabButton
                  key={tab.id}
                  tab={tab}
                  active={tab.id === props.activeTabId}
                  ownsDesktopTitleBar={ownsDesktopTitleBar}
                  onActivate={() => props.onActivate(tab.id)}
                />
              ))}
            </div>
          </ScrollArea>
        </div>
        {props.layoutControls}
      </div>
      <div className="flex min-h-0 flex-1 flex-col" data-right-panel-surface-content>
        {props.children}
      </div>
    </PreviewPanelShell>
  );
}
