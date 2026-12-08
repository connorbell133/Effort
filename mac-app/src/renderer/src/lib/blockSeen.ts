// When you last looked at a block (localStorage) and when you last sent to it (this page), for the row status rules in
// blockSeen.logic.ts. One small store, so every row re-renders when either changes.
import { useSyncExternalStore } from "react";

const VISITED = "rex-effort:visited:";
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

export function markVisited(...blockIds: string[]) {
  try {
    for (const id of blockIds) localStorage.setItem(VISITED + id, String(Date.now()));
  } catch {
    // private mode: unread just stays
  }
  bump();
}

/** Its Done shows again: as if never opened since it finished. */
export function markUnread(blockId: string) {
  try {
    localStorage.removeItem(VISITED + blockId);
  } catch {
    // private mode: nothing was stored
  }
  bump();
}

export const sentAt = (blockId: string) => sent.get(blockId);

export function visitedAt(blockId: string): number | undefined {
  try {
    const v = localStorage.getItem(VISITED + blockId);
    return v ? Number(v) : undefined;
  } catch {
    return undefined;
  }
}

/** Re-render when a send or a visit is recorded (and once a minute, so a send's Working wears off). */
export function useSeenVersion() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      const t = setInterval(cb, 15_000);
      return () => {
        listeners.delete(cb);
        clearInterval(t);
      };
    },
    () => version + Math.floor(Date.now() / 15_000) * 1e6,
  );
}
