// Which inbox items become system notifications: pure, so the rules are tested (notifications.ts shows them).
import type { EffortSummary, InboxItem } from "../../../shared/effort.ts";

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
 * once: by id and text, so a block that asks again with another question notifies again, and one that drops out of a
 * portfolio (a failed collect) and comes back does not. Kinds turned off, and items whose chat (ask, done) or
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
      const key = `${effortKey}\n${item.id}\n${item.text}`;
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

/** Needs you across every effort: the dock badge and the tab title's count. */
export const needsYouTotal = (efforts: readonly EffortSummary[] | null): number =>
  (efforts ?? []).reduce((n, e) => n + e.needs_you, 0);

/** The tab title with the count in front, as mail apps do: "(3) rex-effort". */
export const countedTitle = (title: string, count: number): string => (count > 0 ? `(${count}) ${title}` : title);
