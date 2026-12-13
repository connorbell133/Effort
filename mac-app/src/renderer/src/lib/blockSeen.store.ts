// When you last looked at a block (localStorage) and when you last sent to it (this page), for the row status rules in
// blockSeen.logic.ts, plus independent per-generation notification preferences. One store notifies every row.
import type { EffortHome, InboxItem } from "../../../../../engine/node/src/shared/effort.ts";
import { notificationKey, unreadCompletion, type CompletionVisit } from "./blockSeen.logic.ts";

const VISITED = "rex-effort:visited:";
const VISITED_GENERATION = "rex-effort:visited-generation:";
const ARCHIVED = "rex-effort:notification-archived:";
const READ = "rex-effort:notification-read:";
const sent = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;
const bump = () => {
  version++;
  for (const l of listeners) l();
};

export function markSent(blockId: string) {
  sent.set(blockId, Date.now());
  bump();
}

/** A send that failed: the row goes back to what it showed. */
export function unmarkSent(blockId: string) {
  sent.delete(blockId);
  bump();
}

export function markVisited(...blocks: { id: string; generation?: string }[]) {
  const at = String(Date.now());
  try {
    for (const { id, generation } of blocks) {
      localStorage.setItem(VISITED + id, at);
      if (generation) localStorage.setItem(VISITED_GENERATION + id, generation);
    }
  } catch {
    // private mode: unread just stays
  }
  bump();
}

/** Its Done shows again: as if never opened since it finished. */
export function markUnread(blockId: string) {
  try {
    localStorage.removeItem(VISITED + blockId);
    localStorage.removeItem(VISITED_GENERATION + blockId);
  } catch {
    // private mode: nothing was stored
  }
  bump();
}

export const sentAt = (blockId: string) => sent.get(blockId);

export const visitedAt: CompletionVisit = (blockId, report) => {
  try {
    if (report?.generation && localStorage.getItem(VISITED_GENERATION + blockId) !== report.generation)
      return undefined;
    const v = localStorage.getItem(VISITED + blockId);
    return v ? Number(v) : undefined;
  } catch {
    return undefined;
  }
};

type NotificationHome = Pick<EffortHome, "host" | "name">;

function preference(prefix: string, home: NotificationHome, item: InboxItem): boolean {
  const key = notificationKey(home, item);
  try {
    return key !== null && localStorage.getItem(prefix + key) === "1";
  } catch {
    return false;
  }
}

function setPreference(prefix: string, home: NotificationHome, item: InboxItem, on: boolean) {
  const key = notificationKey(home, item);
  if (key === null) return;
  try {
    if (on) localStorage.setItem(prefix + key, "1");
    else localStorage.removeItem(prefix + key);
  } catch {
    // Storage unavailable: the notification stays visible.
  }
  bump();
}

export const notificationArchived = (home: NotificationHome, item: InboxItem) => preference(ARCHIVED, home, item);
export const setNotificationArchived = (home: NotificationHome, item: InboxItem, on: boolean) => setPreference(ARCHIVED, home, item, on);

export function notificationRead(home: NotificationHome, item: InboxItem): boolean {
  return item.kind === "done"
    ? item.block !== null && !unreadCompletion({ state: "idle", since: null }, item, visitedAt(item.block, item))
    : preference(READ, home, item);
}

export function setNotificationRead(home: NotificationHome, item: InboxItem, on: boolean) {
  if (item.kind !== "done") return setPreference(READ, home, item, on);
  if (item.block === null) return;
  if (on) markVisited({ id: item.block, generation: item.generation });
  else markUnread(item.block);
}

/** Notify subscribers on changes and every 15 seconds, so a send's Working wears off. */
export function subscribeSeen(cb: () => void) {
  listeners.add(cb);
  const t = setInterval(cb, 15_000);
  return () => {
    listeners.delete(cb);
    clearInterval(t);
  };
}

export const seenVersion = () => version + Math.floor(Date.now() / 15_000) * 1e6;
