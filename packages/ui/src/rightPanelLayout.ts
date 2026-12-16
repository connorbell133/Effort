// Where the right panel goes, and whether it is open. Ported in spirit from t3code apps/web/src/rightPanelLayout.ts,
// which switched on a viewport media query. The viewport doesn't say how much room the chat has: the sidebar takes
// its share first, so at 1024 px a 980 px query left the chat 390 px beside the panel (EFT-319). The rule here
// measures the row the chat and the panel share (the viewport less the sidebar, whatever its width).

// Every width here is in rem, as the sidebar, the sheet and the text are: at 200 % text (a browser's text zoom or the
// interface font size setting) the docked panel keeps room for its tabs and the chat for its header, rather than
// staying at its pixel width while everything in it doubles (EFT-340). Callers pass the root font size in px.

/** One rem in px when the root font size can't be read (no DOM): the browser default. */
export const DEFAULT_REM = 16;
/** The panel's narrowest docked width, in rem (320 px at the default text size). */
export const RIGHT_PANEL_MIN_WIDTH_REM = 20;
/** The panel's width before it is resized, in rem (380 px at the default text size). */
export const RIGHT_PANEL_DEFAULT_WIDTH_REM = 23.75;
/** The chat column's narrowest width beside a docked panel, in rem: below it the composer and header are cramped. */
export const CHAT_COLUMN_MIN_WIDTH_REM = 27.5;

/** The panel's narrowest docked width in px. */
export function rightPanelMinWidth(rem = DEFAULT_REM): number {
  return RIGHT_PANEL_MIN_WIDTH_REM * rem;
}

/** Docked when the panel at its narrowest still leaves the chat its minimum; otherwise a sheet over the chat. */
export function rightPanelMode(rowWidth: number, rem = DEFAULT_REM): "inline" | "sheet" {
  return rowWidth >= (RIGHT_PANEL_MIN_WIDTH_REM + CHAT_COLUMN_MIN_WIDTH_REM) * rem ? "inline" : "sheet";
}

/** The docked panel's widest width in a row: whatever leaves the chat its minimum, but never under the panel's own. */
export function rightPanelMaxWidth(viewportWidth: number, rowWidth?: number, rem = DEFAULT_REM): number {
  const fractionCap = Math.floor(viewportWidth * 0.7);
  const rowCap = rowWidth === undefined ? Infinity : Math.floor(rowWidth - CHAT_COLUMN_MIN_WIDTH_REM * rem);
  // Keep max >= min; an inverted clamp would overwrite the saved width on drag end.
  return Math.max(rightPanelMinWidth(rem), Math.min(fractionCap, rowCap));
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

/** Where another tab's writes to the stored state are heard: the window's `storage` event. */
type StorageEvents = {
  addEventListener(type: "storage", listener: (event: Pick<StorageEvent, "key" | "newValue">) => void): void;
  removeEventListener(type: "storage", listener: (event: Pick<StorageEvent, "key" | "newValue">) => void): void;
};

/**
 * The docked panel's remembered open state: one store per page, outside React, so every chat reads the same. Other
 * tabs of the app share the stored value, so a change there (the `storage` event) is this page's change too (EFT-342).
 */
export function createRightPanelOpenStore(storage: PanelStorage | undefined, events?: StorageEvents) {
  let open = readStoredRightPanelOpen(storage);
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const onStorage = (event: Pick<StorageEvent, "key" | "newValue">) => {
    // A null key is the whole storage cleared: back to the default, as on a first load.
    if (event.key !== null && event.key !== RIGHT_PANEL_OPEN_STORAGE_KEY) return;
    const next = readStoredRightPanelOpen(storage);
    if (next === open) return;
    open = next;
    notify();
  };
  return {
    subscribe(listener: () => void) {
      if (listeners.size === 0) {
        // Missed while nobody listened: read again before hearing the rest.
        open = readStoredRightPanelOpen(storage);
        events?.addEventListener("storage", onStorage);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) events?.removeEventListener("storage", onStorage);
      };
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
      notify();
    },
  };
}

export type RightPanelOpenStore = ReturnType<typeof createRightPanelOpenStore>;
