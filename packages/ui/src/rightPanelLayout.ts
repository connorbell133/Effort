// Where the right panel goes, and whether it is open. Ported in spirit from t3code apps/web/src/rightPanelLayout.ts,
// which switched on a viewport media query. The viewport doesn't say how much room the chat has: the sidebar takes
// its share first, so at 1024 px a 980 px query left the chat 390 px beside the panel (EFT-319). The rule here
// measures the row the chat and the panel share (the viewport less the sidebar, whatever its width).

/** The panel's narrowest docked width. */
export const RIGHT_PANEL_MIN_WIDTH = 320;
/** The chat column's narrowest width beside a docked panel: below it the composer and header are cramped. */
export const CHAT_COLUMN_MIN_WIDTH = 440;

/** Docked when the panel at its narrowest still leaves the chat its minimum; otherwise a sheet over the chat. */
export function rightPanelMode(rowWidth: number): "inline" | "sheet" {
  return rowWidth >= RIGHT_PANEL_MIN_WIDTH + CHAT_COLUMN_MIN_WIDTH ? "inline" : "sheet";
}

/** The docked panel's widest width in a row: whatever leaves the chat its minimum, but never under the panel's own. */
export function rightPanelMaxWidth(viewportWidth: number, rowWidth?: number, maxFraction = 0.7): number {
  const fractionCap = Math.floor(viewportWidth * maxFraction);
  const rowCap = rowWidth === undefined ? Infinity : Math.floor(rowWidth) - CHAT_COLUMN_MIN_WIDTH;
  // Keep max >= min; an inverted clamp would overwrite the saved width on drag end.
  return Math.max(RIGHT_PANEL_MIN_WIDTH, Math.min(fractionCap, rowCap));
}

// Open state, kept the way the sidebar keeps its own (ui/sidebar.tsx): the docked panel's open state is remembered
// across reloads, and the sheet's is not and starts closed (hooks/useRightPanel.ts). They are two states, not one
// read two ways, so a panel left open at desktop width never becomes a sheet covering the chat when the window
// narrows (EFT-320).
export const RIGHT_PANEL_OPEN_STORAGE_KEY = "rex-effort:right-panel-open";

type PanelStorage = Pick<Storage, "getItem" | "setItem">;

export function readStoredRightPanelOpen(storage: PanelStorage | undefined): boolean {
  try {
    const stored = JSON.parse(storage?.getItem(RIGHT_PANEL_OPEN_STORAGE_KEY) ?? "null") as unknown;
    return typeof stored === "boolean" ? stored : true;
  } catch {
    return true;
  }
}

/** The docked panel's remembered open state: one store per page, outside React, so every chat reads the same. */
export function createRightPanelOpenStore(storage: PanelStorage | undefined) {
  let open = readStoredRightPanelOpen(storage);
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: () => open,
    setOpen(next: boolean) {
      try {
        storage?.setItem(RIGHT_PANEL_OPEN_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Storage full or blocked: the state still holds for this page.
      }
      if (next === open) return;
      open = next;
      for (const listener of listeners) listener();
    },
  };
}

export type RightPanelOpenStore = ReturnType<typeof createRightPanelOpenStore>;
