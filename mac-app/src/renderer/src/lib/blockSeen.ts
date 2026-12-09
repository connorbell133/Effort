import { useSyncExternalStore } from "react";
import { seenVersion, subscribeSeen } from "./blockSeen.store.ts";

export { markSent, unmarkSent, markVisited, markUnread, sentAt, visitedAt } from "./blockSeen.store.ts";
export { notificationArchived, setNotificationArchived, notificationRead, setNotificationRead } from "./blockSeen.store.ts";

export function useSeenVersion() {
  return useSyncExternalStore(subscribeSeen, seenVersion);
}
