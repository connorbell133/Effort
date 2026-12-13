// Which tab the chat's right panel opens on. Pure, for the tests: ChatRightPanel reads and writes the stored pick.

/** The open block's Session, the effort's surfaces, then the open block's Changes (shown when it has a checkout). */
export type PanelTab = "session" | "inbox" | "work" | "blocks" | "bursts" | "changes";
export const PANEL_TABS: ReadonlyArray<PanelTab> = ["session", "inbox", "work", "blocks", "bursts", "changes"];

/**
 * The tab a block's chat opens on: a file just opened; else the tab a link asked for (?panel=changes); else a closed
 * block's Changes; else the tab last picked in this effort, Session until one is.
 */
export function openTab(o: { file: boolean; initialTab: PanelTab | undefined; closed: boolean; stored: string | null }): PanelTab | "file" {
  if (o.file) return "file";
  return o.initialTab ?? (o.closed ? "changes" : (PANEL_TABS.find((t) => t === o.stored) ?? "session"));
}

/** What a pick stores as the effort's default: an effort tab or Session; Changes is that block's, so it is not kept. */
export const storedPick = (tab: PanelTab | "file"): PanelTab | null => (tab === "file" || tab === "changes" ? null : tab);
