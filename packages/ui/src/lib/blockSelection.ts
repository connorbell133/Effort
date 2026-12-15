// The sidebar's multi-selection of block rows (cmd / shift-click, or Select mode on touch), one store for every row.
import { useSyncExternalStore } from "react";

import { EMPTY, type Selection } from "./blockSelection.logic";

let state: Selection = EMPTY;
/** Select mode (touch): a tap toggles a row instead of opening it. Holds the effort it is on for. */
let selecting: string | null = null;
const listeners = new Set<() => void>();
let snapshot: { selection: Selection; selecting: string | null } = { selection: state, selecting };

export function setSelection(next: Selection | ((s: Selection) => Selection)) {
  state = typeof next === "function" ? next(state) : next;
  emit();
}

export function setSelecting(effort: string | null) {
  selecting = effort;
  if (effort === null) state = EMPTY;
  emit();
}

export const clearSelection = () => {
  if (state.ids.size || selecting) setSelecting(null);
};

function emit() {
  snapshot = { selection: state, selecting };
  for (const l of listeners) l();
}

export function useBlockSelection() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snapshot,
  );
}
