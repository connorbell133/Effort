// Which inbox items become system notifications: pure, so the rules are tested (notifications.ts shows them).
import type { EffortSummary, InboxItem } from "../../../../../engine/node/src/shared/effort.ts";
import { unreadReports, type CompletionVisit } from "./blockSeen.logic.ts";
import { ago } from "../components/chat/SessionSurface.logic.ts";

export type NoteKind = InboxItem["kind"];

/** A notification to show, and where clicking it goes: the block's chat, or (block null) the effort's dashboard. */
export interface Note {
  key: string;
  kind: NoteKind;
  title: string;
  body: string;
  host: string;
  effort: string;
  block: string | null;
}

/** What earlier portfolios held: every item seen (by id and text), and the efforts whose inbox was known. */
export interface Seen {
  items: ReadonlySet<string>;
  efforts: ReadonlySet<string>;
}
export const NOTHING_SEEN: Seen = { items: new Set(), efforts: new Set() };

/** What is on screen while the window has focus: a block's chat, an effort's dashboard (block null), or neither. */
export type OnScreen = { host: string; effort: string; block: string | null } | null;

/**
 * The notifications for items in `next` that no earlier portfolio held. An effort's items count as new only once its
 * inbox was known before, so what was there at start (or when an effort first loads) never notifies. An item notifies
 * once: by id and text (and a merge item's PR head), so a block that asks again with another question, or a ready PR
 * that comes back ready with a new head, notifies again, and one that drops out of a portfolio (a failed collect) and
 * comes back does not. Kinds turned off, and items whose chat (ask, done) or
 * dashboard (merge) is on screen, are seen without notifying.
 * Implementation note: `items` grows for the run, by every distinct item; prune to the present ones if a run ever lasts weeks.
 */
export function inboxNotes(
  prev: Seen,
  next: readonly EffortSummary[],
  opts: { kinds: Readonly<Record<NoteKind, boolean>>; onScreen: OnScreen },
): { seen: Seen; show: Note[] } {
  const items = new Set(prev.items);
  const efforts = new Set(prev.efforts);
  const show: Note[] = [];
  for (const e of next) {
    if (!e.inbox) continue;
    const effortKey = `${e.host}\n${e.name}`;
    for (const item of e.inbox) {
      // A merge item is also its PR's head: a push to a ready PR makes it a new decision. Not `generation`, whose
      // update time changes on any edit to the PR.
      const key = `${effortKey}\n${item.id}\n${item.text}` + (item.kind === "merge" && item.head ? `\n${item.head}` : "");
      if (items.has(key)) continue;
      items.add(key);
      const note: Note = {
        key,
        kind: item.kind,
        title: `${item.title} · ${e.session}`,
        body: item.text,
        host: e.host,
        effort: e.name,
        block: item.kind === "merge" ? null : item.block,
      };
      const s = opts.onScreen;
      const shown = s !== null && s.host === note.host && s.effort === note.effort && s.block === note.block;
      if (prev.efforts.has(effortKey) && opts.kinds[item.kind] && !shown) show.push(note);
    }
    efforts.add(effortKey);
  }
  return { seen: { items, efforts }, show };
}

/** An ask, or a merge decision whose readiness is current; a stale merge still shows but is not counted. */
export const actionable = (item: InboxItem): boolean => item.kind !== "done" && item.confirmed_at === undefined;

/** "Stale · last ready 12m ago" for a merge item while PR status can't be refreshed; null otherwise. */
export const staleLabel = (item: InboxItem, now = Date.now()): string | null =>
  item.confirmed_at === undefined ? null : `Stale · last ready ${ago(item.confirmed_at, now) ?? "unknown"}`;

/** Needs you across every effort: the dock badge and the tab title's count. */
export const attentionCount = (effort: EffortSummary): number =>
  effort.inbox?.filter(actionable).length ?? effort.needs_you;

export const needsYouTotal = (efforts: readonly EffortSummary[] | null): number =>
  (efforts ?? []).reduce((n, e) => n + attentionCount(e), 0);

/** The tab title with the count in front, as mail apps do: "(3) rex-effort". */
export const countedTitle = (title: string, count: number): string => (count > 0 ? `(${count}) ${title}` : title);

export type AttentionSummary = { actionable: number; unread: number };

/** Visits clear completion reports only; asks and merge decisions remain actionable until resolved. */
export function effortAttentionSummary(
  effort: EffortSummary,
  visitedAt: CompletionVisit,
): AttentionSummary {
  return {
    actionable: attentionCount(effort),
    unread: unreadReports(effort.inbox ?? [], visitedAt).length,
  };
}

/** Pass the dedicated lead and ordinary efforts together to include every project event. */
export function projectAttentionSummary(
  efforts: readonly EffortSummary[],
  visitedAt: CompletionVisit,
): AttentionSummary {
  return efforts.reduce((total, effort) => {
    const summary = effortAttentionSummary(effort, visitedAt);
    return { actionable: total.actionable + summary.actionable, unread: total.unread + summary.unread };
  }, { actionable: 0, unread: 0 });
}

/** Summary data has no working-state evidence; retained bursts alone cannot imply Working. */
export function attentionStatus(summary: AttentionSummary, hasProblems = false): "attention" | "failed" | "unread" | null {
  if (summary.actionable > 0) return "attention";
  if (hasProblems) return "failed";
  return summary.unread > 0 ? "unread" : null;
}
