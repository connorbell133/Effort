import { patchHome, type BoardRevision, type EffortHome, type Patch } from "./effort.ts";

export interface BoardObservation {
  home: EffortHome;
  retiredEpochs: readonly string[];
  fromLegacyReconnect?: boolean;
}

/** A closing summary marks the end of a stream that no longer has periodic observations. */
export function checkBoardWatermark(current: BoardObservation, revision: BoardRevision): BoardObservation | null {
  const old = current.home.revision;
  if (revision.host !== current.home.host || current.retiredEpochs.includes(revision.epoch)) return current;
  return old?.epoch === revision.epoch && old.sequence >= revision.sequence ? current : null;
}

/** The reply can be older than a patch that already arrived, or pending while the host reconnects. */
export function reconcileBoard(current: BoardObservation | null, incoming: BoardObservation | null): BoardObservation | null {
  if (!incoming) return current;
  if (!current) return incoming;
  if (incoming.home.host !== current.home.host || incoming.home.name !== current.home.name) return current;
  const old = current.home.revision;
  const next = incoming.home.revision;
  if (next && (next.host !== current.home.host || current.retiredEpochs.includes(next.epoch))) return current;
  if (!old) return { home: incoming.home, retiredEpochs: current.retiredEpochs };
  if (!next) return incoming.fromLegacyReconnect
    ? { home: incoming.home, retiredEpochs: [...current.retiredEpochs, old.epoch] }
    : current;
  if (old.epoch === next.epoch) return next.sequence > old.sequence ? { ...current, home: incoming.home } : current;
  // Only a full response can establish a new service run. Its predecessor cannot be replayed later.
  return { home: incoming.home, retiredEpochs: [...current.retiredEpochs, old.epoch] };
}

/** Null asks for a fresh snapshot of just this effort. A rejected patch never removes the saved Board. */
export function applyBoardPatch(current: BoardObservation, patch: Patch): BoardObservation | null {
  if (!("effort" in patch) || patch.effort !== current.home.name) return current;
  const old = current.home.revision;
  const next = patch.revision;
  if (next) {
    if (next.host !== current.home.host || current.retiredEpochs.includes(next.epoch)) return current;
    if (!old || old.epoch !== next.epoch) return null;
    if (next.sequence <= old.sequence) return current;
    if (next.sequence !== old.sequence + 1) return null;
  } else if (old) {
    // A compatibility update carries no ordering evidence. Keep the versioned Board until a snapshot arrives.
    return null;
  }
  const home = patchHome(current.home, patch);
  return home && { ...current, home: next ? { ...home, revision: next } : home };
}
