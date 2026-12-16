// The right panel's mode and open state, for the chat that hosts it (ChatView). The rules live in rightPanelLayout.ts.
import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from "react";

import { observeResize } from "../lib/observeResize";
import { useRootFontSize } from "./useRootFontSize";
import { createRightPanelOpenStore, type RightPanelOpenStore, rightPanelMode } from "../rightPanelLayout";

type Mode = "inline" | "sheet";

let store: RightPanelOpenStore | null = null;
const openStore = () => (store ??= typeof window === "undefined"
  ? createRightPanelOpenStore(undefined)
  : createRightPanelOpenStore(window.localStorage, window));

/**
 * Docked or a sheet, and whether it shows.
 *
 * The mode comes from the width of the row the chat and the panel share (`attachRow` is that row's ref callback). It is
 * measured in the ref callback and then by observeResize, both before paint, so a load never paints the wrong mode.
 *
 * Docked, the open state is remembered across reloads and shared by every chat, and by the app's other tabs. As a sheet it is this chat's own: it
 * starts closed and closes each time the layout changes mode.
 *
 * `openFor` names something that asks for the panel (a linked file, a Changes action): each new one opens it once, in
 * the measured mode, and closing it afterwards holds.
 */
export function useRightPanel(openFor: string | null) {
  const [rowWidth, setRowWidth] = useState<number | null>(null);
  // The rule is in rem, so text zoom moves the threshold as a narrower window would (EFT-340).
  const rem = useRootFontSize();
  // Before the row is measured, the viewport is the widest it can be.
  const mode: Mode = rightPanelMode(rowWidth ?? (typeof window === "undefined" ? 1280 : window.innerWidth), rem);
  // Stable, so React attaches it once per row rather than on every render.
  const attachRow = useCallback((row: HTMLElement | null) => {
    if (!row) return undefined;
    setRowWidth(row.clientWidth);
    return observeResize(row, () => setRowWidth(row.clientWidth));
  }, []);

  const panels = openStore();
  const inline = useSyncExternalStore(panels.subscribe, panels.getSnapshot, panels.getSnapshot);
  // `mode` is the measured mode the sheet state belongs to; null until the row is first measured.
  const [sheet, setSheet] = useState<{ mode: Mode | null; open: boolean }>({ mode: null, open: false });
  // Each change of measured mode starts the sheet closed, so a docked panel never carries over as a sheet over the chat.
  if (rowWidth !== null && sheet.mode !== mode) setSheet({ mode, open: false });
  const open = mode === "sheet" ? sheet.mode === "sheet" && sheet.open : inline;
  const setOpen = (next: boolean) => (mode === "sheet" ? setSheet({ mode, open: next }) : panels.setOpen(next));

  const [opened, setOpened] = useState<string | null>(null);
  const measured = rowWidth !== null;
  // A layout effect, not a render-time update: opening the docked panel writes the remembered state.
  useLayoutEffect(() => {
    if (!measured || openFor === null || opened === openFor) return;
    setOpened(openFor);
    setOpen(true);
  });
  return { mode, attachRow, open, setOpen };
}
