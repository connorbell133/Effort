// Ported from t3code apps/web/src/components/RightPanelTabs.tsx: surfaces are four fixed tabs (Inbox, Work, Blocks,
// Bursts). Dropped: surface kinds (browser, terminal, diff, files, devices, side chats, PR surfaces), the add-surface
// menu and empty state, closing, drag-reorder, multi-select, context menus, renaming, audio, tab scroll buttons and
// keyboard shortcuts; the tabs are Base UI's (ui/tabs.tsx). A tab may close (t3code's PanelTabCloseButton): the File tab.
import { type ComponentType, type ReactNode, useEffect, useRef } from "react";

import { useGT } from "../lib/i18n";
import { isElectron } from "../env";
import type { PreviewPanelInlineSize } from "../hooks/usePreviewPanelInlineSize";
import { cn } from "../lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../workspaceTitlebar";
import { PanelTabCloseButton } from "./ui/panel-tab-close-button";
import { PreviewPanelShell } from "./preview/PreviewPanelShell";
import { ScrollArea } from "./ui/scroll-area";
import { Tabs, TabsList, TabsPanel, TabsTab } from "./ui/tabs";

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

// The tab is one button that carries its own size, hover and focus ring (EFT-321: it was a tiny button under a
// ::before overlay, so focus ringed a 6 px count or nothing, and the tabs had no arrow keys). A file tab's close
// button sits beside it over the icon, never inside it: a button inside a button is invalid and unreachable.
function RightPanelTabButton(props: { tab: RightPanelTab; active: boolean; ownsDesktopTitleBar: boolean }) {
  const { tab } = props;
  const Icon = tab.icon;

  return (
    <div
      data-active-tab={props.active}
      className={cn(
        "group/tab relative flex shrink-0 scroll-mx-6 items-center",
        props.ownsDesktopTitleBar && "[-webkit-app-region:no-drag]",
      )}
    >
      <TabsTab
        value={tab.id}
        title={tab.title}
        className={cn(
          "flex h-6 min-w-0 items-center gap-1 rounded-md pr-2 text-xs",
          tab.onClose ? "pl-6" : "pl-1.5",
          props.active ? "max-w-36" : "max-w-24", // an open file's name gives way to the tab that is open
          props.active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        )}
      >
        {tab.onClose ? null : (
          <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
            <Icon className="size-3" />
          </span>
        )}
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
      </TabsTab>
      {tab.onClose ? (
        <span className="absolute top-1/2 left-1 -translate-y-1/2">
          <PanelTabCloseButton label={`Close ${tab.title}`} onClick={tab.onClose}>
            <Icon className="size-3" />
          </PanelTabCloseButton>
        </span>
      ) : null}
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
      <Tabs
        value={props.activeTabId}
        onValueChange={(value) => props.onActivate(String(value))}
        className="flex min-h-0 flex-1 flex-col"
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
              <TabsList ref={listRef} className="flex h-full w-max min-w-full items-center gap-1">
                {props.tabs.map((tab) => (
                  <RightPanelTabButton
                    key={tab.id}
                    tab={tab}
                    active={tab.id === props.activeTabId}
                    ownsDesktopTitleBar={ownsDesktopTitleBar}
                  />
                ))}
              </TabsList>
            </ScrollArea>
          </div>
          {props.layoutControls}
        </div>
        <TabsPanel value={props.activeTabId} className="flex min-h-0 flex-1 flex-col" data-right-panel-surface-content>
          {props.children}
        </TabsPanel>
      </Tabs>
    </PreviewPanelShell>
  );
}
