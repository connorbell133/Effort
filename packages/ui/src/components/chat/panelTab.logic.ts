// Which tab the chat's right panel opens on. Pure, for the tests: ChatRightPanel reads and writes the stored pick.

/** The open block's Session, the effort's surfaces, then the open block's Changes (shown when it has a checkout). */
export type PanelTab = "session" | "inbox" | "work" | "blocks" | "bursts" | "changes";
export const PANEL_TABS: ReadonlyArray<PanelTab> = ["session", "inbox", "work", "blocks", "bursts", "changes"];

/**
 * The tabs this client can fill: Session needs the bridge's `session`, Changes its `diff`. A browser on a gateway that
 * offers neither gets the effort's tabs only, rather than tabs that can only fail.
 */
export interface PanelReads {
  session: boolean;
  changes: boolean;
}

export const offeredTab = (tab: PanelTab, reads: PanelReads): boolean =>
  tab === "session" ? reads.session : tab === "changes" ? reads.changes : true;

/**
 * The tab a block's chat opens on: a file just opened; else the tab a link asked for (?panel=changes); else a closed
 * block's Changes; else the tab last picked in this effort, Session until one is. A tab this client cannot fill is
 * skipped: Inbox stands in for Session.
 */
export function openTab(o: { file: boolean; initialTab: PanelTab | undefined; closed: boolean; stored: string | null; reads: PanelReads }): PanelTab | "file" {
  if (o.file) return "file";
  const ok = (tab: PanelTab | undefined) => (tab && offeredTab(tab, o.reads) ? tab : undefined);
  return ok(o.initialTab) ?? (o.closed ? ok("changes") : undefined) ?? ok(PANEL_TABS.find((t) => t === o.stored)) ?? ok("session") ?? "inbox";
}

/** What a pick stores as the effort's default: an effort tab or Session; Changes is that block's, so it is not kept. */
export const storedPick = (tab: PanelTab | "file"): PanelTab | null => (tab === "file" || tab === "changes" ? null : tab);
