import type { GespenstTerminal } from "@gespenst/core";
import type { NativeTerminal } from "../../../../shared/terminal";
import { focusedFit } from "./terminalInteraction.ts";

type Grid = { columns: number; rows: number };

export function terminalLayout(width: number, height: number, cellWidth: number, cellHeight: number, grid: Grid) {
  if (Math.min(width, height, cellWidth, cellHeight) <= 0) return null;
  const gridWidth = grid.columns * cellWidth, gridHeight = grid.rows * cellHeight;
  return {
    width: gridWidth, height: gridHeight, scale: Math.min(1, width / gridWidth, height / gridHeight),
    columns: Math.max(1, Math.min(1000, Math.floor(width / cellWidth))),
    rows: Math.max(1, Math.min(1000, Math.floor(height / cellHeight))),
  };
}

// Rex's ordered data stream sets the grid at the correct point between VT writes.
// Only the focused viewer proposes a size. A delayed control reply never reflows the stream.
export function observeTerminalLayout(
  viewport: HTMLElement, frame: HTMLIFrameElement, term: GespenstTerminal,
  grid: Grid, resize: (columns: number, rows: number) => ReturnType<NativeTerminal["resize"]>,
  fail: (error: unknown) => void,
) {
  const doc = frame.contentDocument!;
  let active = true, owned = false, serial = 0, scheduled = 0, lastRequest = "";
  const focused = () => active && !document.hidden && document.hasFocus() &&
    document.activeElement === frame && term.element.contains(doc.activeElement);
  const measure = () => {
    // The dedicated viewport has no padding, border or scrollbar. Its rect retains fractional CSS pixels.
    const { width, height } = viewport.getBoundingClientRect();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    return terminalLayout(width, height, term.geometry.cellWidthPx / dpr, term.geometry.cellHeightPx / dpr, grid);
  };
  const request = focusedFit(focused, async () => {
    const layout = measure();
    if (!layout || owned) return;
    const { columns, rows } = layout;
    const key = columns + "x" + rows;
    if (key === lastRequest || (columns === grid.columns && rows === grid.rows)) return;
    lastRequest = key;
    const revision = serial;
    viewport.dataset.requestedGrid = key;
    const ack = await resize(columns, rows);
    if (!active) return;
    viewport.dataset.resizeAck = ack.columns + "x" + ack.rows;
    if (serial === revision) {
      owned = ack.owned;
      viewport.dataset.gridOwned = String(owned);
    }
  });
  function paint() {
    if (!active) return;
    // The fixed creation options follow the last observed Rex grid, even in Gespenst's own ResizeObserver.
    term.resize();
    const layout = measure();
    if (!layout) { lastRequest = ""; return; }
    frame.style.width = layout.width + "px";
    frame.style.height = layout.height + "px";
    frame.style.transform = `scale(${layout.scale})`;
    viewport.dataset.grid = grid.columns + "x" + grid.rows;
    void request().catch(fail);
  }
  function schedule() {
    if (active && !scheduled) scheduled = requestAnimationFrame(() => { scheduled = 0; paint(); });
  }
  const refocus = () => { lastRequest = ""; schedule(); };
  const observer = new ResizeObserver(schedule);
  observer.observe(viewport);
  const abort = new AbortController();
  const options = { signal: abort.signal };
  doc.addEventListener("focusin", refocus, options);
  window.addEventListener("resize", schedule, options);
  document.addEventListener("visibilitychange", refocus, options);
  doc.fonts?.addEventListener("loadingdone", schedule, options);
  function watchZoom() {
    window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener("change", () => {
      watchZoom(); schedule();
    }, { ...options, once: true });
  }
  watchZoom();
  paint();
  return {
    focused,
    grid(columns: number, rows: number, external: boolean) {
      serial++;
      if (external !== owned) lastRequest = "";
      owned = external;
      viewport.dataset.gridOwned = String(owned);
      grid.columns = columns; grid.rows = rows;
      paint();
    },
    close() {
      active = false;
      cancelAnimationFrame(scheduled);
      observer.disconnect();
      abort.abort();
    },
  };
}
