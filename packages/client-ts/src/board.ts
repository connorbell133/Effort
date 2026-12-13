import type { Board, BoardRevision, Patch } from "./protocol.js";

export interface BoardObservation {
  home: Board;
  retiredEpochs: readonly string[];
  fromLegacyReconnect?: boolean;
}

export function checkBoardWatermark(current: BoardObservation, revision: BoardRevision): BoardObservation | null {
  const old = current.home.revision;
  if (revision.host !== current.home.host || current.retiredEpochs.includes(revision.epoch)) return current;
  return old?.epoch === revision.epoch && old.sequence >= revision.sequence ? current : null;
}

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
  // A full reply can establish a new epoch. Streamed replacements use normal ordering.
  return { home: incoming.home, retiredEpochs: [...current.retiredEpochs, old.epoch] };
}

export function applyBoardPatch(current: BoardObservation, patch: Patch): BoardObservation | null {
  if (!("effort" in patch) || patch.effort !== current.home.name) return current;
  const old = current.home.revision;
  const next = patch.revision;
  if (next) {
    if (next.host !== current.home.host || current.retiredEpochs.includes(next.epoch)) return current;
    if (!old || next.epoch !== old.epoch || next.sequence > old.sequence + 1) return null;
    if (next.sequence <= old.sequence) return current;
  } else if (old) return null;

  let home: Board;
  if ("home" in patch) {
    if (patch.home.host !== current.home.host || patch.home.name !== current.home.name) return current;
    home = patch.home;
  } else if ("prs" in patch) home = { ...current.home, prs: patch.prs };
  else if ("block" in patch) {
    if (!current.home.blocks.some(block => block.id === patch.block)) return null;
    home = { ...current.home, blocks: current.home.blocks.map(block => block.id === patch.block ? { ...block, ...patch.fields } : block) };
  } else home = { ...current.home, ...patch.fields, host: current.home.host, name: current.home.name };
  return { ...current, home: next ? { ...home, revision: next } : home };
}

export interface BoardScope {
  host: string;
  effort: string;
}

/**
 * One view per host and effort. The caller supplies authenticated source identity
 * and fetches a scoped snapshot when the observation reports a gap.
 */
export function createBoardCache() {
  const boards = new Map<string, Map<string, BoardObservation>>();
  const read = ({ host, effort }: BoardScope) => boards.get(host)?.get(effort);
  function save({ host, effort }: BoardScope, observation: BoardObservation) {
    const scoped = boards.get(host) ?? new Map<string, BoardObservation>();
    scoped.set(effort, observation);
    boards.set(host, scoped);
  }

  return {
    read(scope: BoardScope): Board | undefined { return read(scope)?.home; },
    snapshot(scope: BoardScope, incoming: Board, options: { fromLegacyReconnect?: boolean } = {}): Board | undefined {
      const previous = read(scope);
      if (incoming.host !== scope.host || incoming.name !== scope.effort
        || incoming.revision && incoming.revision.host !== scope.host) return previous?.home;
      const updated = reconcileBoard(previous ?? null, { home: incoming, retiredEpochs: [], ...options });
      if (updated) save(scope, updated);
      return updated?.home;
    },
    patch(scope: BoardScope, patch: Patch): { status: "applied" | "ignored" | "refresh"; board?: Board } {
      const previous = read(scope);
      if ("summary" in patch) {
        const revision = patch.boardRevision;
        if (previous && patch.summary.name === scope.effort && revision?.host === scope.host
          && !checkBoardWatermark(previous, revision)) return { status: "refresh", board: previous.home };
        return { status: "ignored", board: previous?.home };
      }
      if (patch.effort !== scope.effort) return { status: "ignored", board: previous?.home };
      if (patch.revision && patch.revision.host !== scope.host) return { status: "ignored", board: previous?.home };
      if (!previous) return { status: "refresh" };
      const updated = applyBoardPatch(previous, patch);
      if (!updated) return { status: "refresh", board: previous.home };
      if (updated === previous) return { status: "ignored", board: previous.home };
      save(scope, updated);
      return { status: "applied", board: updated.home };
    },
    delete({ host, effort }: BoardScope): void {
      const scoped = boards.get(host);
      scoped?.delete(effort);
      if (!scoped?.size) boards.delete(host);
    },
  };
}
