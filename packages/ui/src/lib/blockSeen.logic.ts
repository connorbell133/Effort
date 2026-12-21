// Pure rules for a block row's status beside Rex's state: a send shows Sent at once, and Done means "finished
// since you last looked" (t3code's unread), so a finished chat you have read shows nothing.

import type { Block, EffortHome, InboxItem } from "../shared/effort.ts";
import type { BlockStatus } from "../shared/blockStatus.ts";

export const doneReport = (inbox: readonly InboxItem[], id: string) =>
  inbox.find((item) => item.kind === "done" && item.block === id);

export type CompletionVisit = (id: string, report?: InboxItem) => number | undefined;

export function unreadCompletion(block: Pick<Block, "state" | "since">, report: InboxItem | undefined, visited: number | undefined) {
  if (!report && block.state !== "done") return false;
  if (report?.generation) return visited === undefined;
  const at = report?.at ?? block.since;
  return at ? unread(at, visited) : visited === undefined;
}

/** Notification identity includes its generation and scope, never just its block or PR. */
export function notificationKey(home: Pick<EffortHome, "host" | "name">, item: InboxItem): string | null {
  const generation = item.generation || (item.at && Number.isFinite(Date.parse(item.at)) ? item.at : null);
  if (!item.id || !generation) return null;
  return JSON.stringify([home.host, home.name, item.kind, item.id, item.block, generation, item.text]);
}

/** Read and archive are independent; only explicit archives leave the active Inbox. */
export function inboxNotifications(inbox: readonly InboxItem[], isArchived: (item: InboxItem) => boolean) {
  const active: InboxItem[] = [];
  const archived: InboxItem[] = [];
  for (const item of inbox) {
    (isArchived(item) ? archived : active).push(item);
  }
  return { active, archived };
}

export type NotificationFilters = {
  read: "all" | "unread" | "read";
  archive: "active" | "archived" | "all";
  kind: "all" | InboxItem["kind"];
};

export function filterNotifications(inbox: readonly InboxItem[], filters: NotificationFilters,
  isRead: (item: InboxItem) => boolean, isArchived: (item: InboxItem) => boolean) {
  const groups = inboxNotifications(inbox, isArchived);
  const items = filters.archive === "all" ? inbox : filters.archive === "archived" ? groups.archived : groups.active;
  return items.filter((item) => (filters.kind === "all" || item.kind === filters.kind) &&
    (filters.read === "all" || isRead(item) === (filters.read === "read")));
}

/** Completion unread counts keep the per-block visit contract, independently of notification archive. */
export function unreadReports(inbox: readonly InboxItem[], visitedAt: CompletionVisit) {
  return inbox.filter((item) => item.kind === "done" && (item.block === null ||
    unreadCompletion({ state: "idle", since: null }, item, visitedAt(item.block, item))));
}

/** How long a send shows Sent when Rex has not reported anything since. */
export const SENT_FOR_MS = 60_000;

const ms = (iso: string | null) => (iso ? Date.parse(iso) : 0);

/** Sent `sentAt` and Rex has said nothing newer yet: show Sent until actual work or a question is observed. */
export const sentPending = (since: string | null, sentAt: number | undefined, now: number, status: BlockStatus) =>
  status !== "working" && status !== "needs-you" &&
  sentAt !== undefined && now - sentAt < SENT_FOR_MS && ms(since) < sentAt;

/** Done with activity after the last visit: unread. */
export const unread = (since: string | null, visitedAt: number | undefined) => ms(since) > (visitedAt ?? 0);
