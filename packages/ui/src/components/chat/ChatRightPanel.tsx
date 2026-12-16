// Ported from t3code apps/web/src/components/chat/ChatRightPanel.tsx: inline beside the chat column, or a sheet on
// narrow layouts (maximizing is dropped); it owns the active tab, kept per effort. Session (the open block's harness
// session) is first and the default; a tab the human picks becomes the effort's default from then on.
import { ActivityIcon, BoxesIcon, FileDiffIcon, FileTextIcon, InboxIcon, ListTodoIcon, ZapIcon } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";

import type { Block, EffortHome } from "../../shared/effort";
import { usePreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import { api, useDiffState } from "../../lib/api";
import { RightPanelSheet } from "../RightPanelSheet";
import { RightPanelTabs } from "../RightPanelTabs";
import { baseName } from "../../shared/fileLinks";
import { FileViewer } from "./FileViewer";
import { isAgent, hasChat } from "../../lib/blocks";
import { RightPanelSurfaceContent } from "./RightPanelSurfaceContent";
import { offeredTab, openTab, PANEL_TABS, type PanelReads, type PanelTab, storedPick } from "./panelTab.logic";
import { SessionSurface } from "./SessionSurface";
import { ScrollArea } from "../ui/scroll-area";
import { FileLinksContext } from "../../lib/fileLinks";
import { usePanelTab } from "./usePanelTab";
import { useSeenVersion, notificationArchived } from "../../lib/blockSeen";
import { inboxNotifications } from "../../lib/blockSeen.logic";

export interface ChatRightPanelProps {
  home: EffortHome;
  /** The block whose chat is open (the orchestrator on the effort home). */
  block: Block | null;
  /** Narrow layout: a sheet over the chat instead of a docked column. */
  sheet: boolean;
  /** Only read in sheet mode; inline, the panel is unmounted when closed. */
  open: boolean;
  onCloseSheet: () => void;
  /** The panel toggle, shown in the sheet's tab bar (inline, it stays in the chat header). */
  layoutControls?: ReactNode;
  /** The tab to open on (a PR's or MERGE item's Changes action); otherwise the block's usual one. */
  initialTab?: PanelTab;
  /** The file open in the File tab (a path a chat linked to), or null. */
  file?: string | null;
  onOpenFile?: (path: string, blockId?: string) => void;
  onCloseFile?: () => void;
}

export type { PanelTab };
// Pierre's diff viewer loads with the first Changes tab opened, not with the app.
const ChangesSurface = lazy(() => import("./ChangesSurface").then((m) => ({ default: m.ChangesSurface })));

// v2: the tab stored before Session existed was picked among the others, so it does not outrank the new default.
const tabKey = (effort: string) => `rex-effort:right-panel-tab-v2:${effort}`;

export function ChatRightPanel({ home, block, sheet, open, onCloseSheet, layoutControls, initialTab, file, onOpenFile, onCloseFile }: ChatRightPanelProps) {
  useSeenVersion();
  const inbox = inboxNotifications(home.inbox, (item) => notificationArchived(home, item)).active;
  // A pick holds for this block (and this file, this link); another block opens on openTab's choice again.
  // The client is known before the app mounts (lib/bridge.ts): a browser on the gateway has neither.
  const reads: PanelReads = { session: !!api.session, changes: !!api.diff };
  const key = `${home.name}\n${block?.id ?? ""}\n${initialTab ?? ""}\n${file ?? ""}`;
  const { active, select, openFile } = usePanelTab(key,
    openTab({ file: !!file, initialTab, closed: block?.state === "closed", stored: localStorage.getItem(tabKey(home.name)), reads }),
    onOpenFile);
  const [recordedFor, setRecordedFor] = useState<string | null>(null);
  const recorded = active === "changes" && recordedFor === key && (!sheet || open);
  const diff = useDiffState(home.name, block?.id ?? null, recorded);
  useEffect(() => {
    if (recordedFor !== key || active !== "changes" || (diff.value && !diff.value.jj?.enabled)) setRecordedFor(null);
  }, [active, key, diff.value, recordedFor]);
  const hasChanges = reads.changes && (!!diff.value?.source || !!diff.value?.jj || active === "changes");
  const inlineSize = usePreviewPanelInlineSize({ widthStorageKey: `rex-effort:right-panel-width:${home.name}` });
  const openPrs = home.prs.filter((p) => p.state === "open").length;
  const others = home.blocks.filter((b) => !hasChat(b)).length;

  const panel = (
    <RightPanelTabs
      mode={sheet ? "sheet" : "inline"}
      inlineSize={inlineSize}
      {...(sheet ? { layoutControls } : {})}
      activeTabId={active}
      onActivate={(id) => {
        if (id === "file") return select("file");
        const tab = PANEL_TABS.find((s) => s === id && offeredTab(s, reads)) ?? "inbox";
        const keep = storedPick(tab);
        if (keep) localStorage.setItem(tabKey(home.name), keep);
        select(tab);
      }}
      tabs={[
        // First, so a long tab strip never scrolls the open file out of sight.
        ...(file && onCloseFile ? [{ id: "file", title: baseName(file), icon: FileTextIcon, onClose: onCloseFile }] : []),
        ...(reads.session ? [{ id: "session", title: "Session", icon: ActivityIcon }] : []),
        {
          id: "inbox",
          title: "Inbox",
          icon: InboxIcon,
          count: inbox.length,
          attention: inbox.some((i) => i.kind === "ask"),
        },
        { id: "work", title: "Work", icon: ListTodoIcon, count: openPrs },
        { id: "blocks", title: "Blocks", icon: BoxesIcon, count: others },
        { id: "bursts", title: "Bursts", icon: ZapIcon, count: home.blocks.filter(isAgent).length },
        ...(hasChanges ? [{ id: "changes", title: "Changes", icon: FileDiffIcon, count: diff.value?.files.length ?? 0 }] : []),
      ]}
    >
      {active === "file" && file && block && onOpenFile ? (
        <FileViewer key={file} effort={home.name} blockId={block.id} path={file} onOpen={openFile} />
      ) : active === "session" && reads.session ? (
        <ScrollArea scrollFade className="min-h-0 flex-1">
          {/* keyed by block: another block's session never shows while this one loads */}
          <div className="pb-4" data-session-surface>
            <SessionSurface key={block?.id ?? ""} block={block} />
          </div>
        </ScrollArea>
      ) : active === "changes" && reads.changes ? (
        <Suspense fallback={null}>
          <ChangesSurface key={`${home.name}/${block?.id}`} state={diff} onRecordedChange={(on) => setRecordedFor(on ? key : null)} />
        </Suspense>
      ) : (
        <FileLinksContext.Provider value={{ open: openFile }}>
          <RightPanelSurfaceContent surface={active === "file" || active === "session" || active === "changes" ? "inbox" : active} home={home} block={block} />
        </FileLinksContext.Provider>
      )}
    </RightPanelTabs>
  );
  if (!sheet) return panel;
  return (
    <RightPanelSheet animationDurationMs={200} open={open} onClose={onCloseSheet}>
      {panel}
    </RightPanelSheet>
  );
}
