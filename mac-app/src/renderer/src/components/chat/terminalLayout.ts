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
  grid: Grid, resize: (columns: number, rows: number, current: () => boolean) => Promise<Awaited<ReturnType<NativeTerminal["resize"]>> | undefined>,
  fail: (error: unknown) => void, fitted: (usable: boolean) => void = () => {},
) {
  const doc = frame.contentDocument!;
  let active = true, owned = false, serial = 0, scheduled = 0, lastRequest = "";
  let effective = "", usable = false;
  let dpr = window.devicePixelRatio;
  const frameFocused = () => active && usable && !document.hidden && document.hasFocus() &&
    document.activeElement === frame && term.element.contains(doc.activeElement);
  const measure = () => {
    // The dedicated viewport has no padding, border or scrollbar. Its rect retains fractional CSS pixels.
    const { width, height } = viewport.getBoundingClientRect();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    return terminalLayout(width, height, term.geometry.cellWidthPx / dpr, term.geometry.cellHeightPx / dpr, grid);
  };
  let desired: ReturnType<typeof measure> = null;
  const focused = () => {
    if (!frameFocused() || !desired) return false;
    const now = measure();
    return !!now && now.width === desired.width && now.height === desired.height && now.scale === desired.scale;
  };
  const request = focusedFit(frameFocused, async () => {
    const layout = desired;
    if (!layout || owned) return;
    const { columns, rows } = layout;
    const key = columns + "x" + rows;
    if (key === lastRequest || (columns === grid.columns && rows === grid.rows)) return;
    lastRequest = key;
    effective = "";
    const revision = serial;
    viewport.dataset.requestedGrid = key;
    viewport.dataset.requestCount = String(Number(viewport.dataset.requestCount || 0) + 1);
    const ack = await resize(columns, rows, () => {
      const now = measure();
      return frameFocused() && !owned && now?.columns === columns && now.rows === rows;
    });
    if (!active) return;
    if (!ack) {
      lastRequest = "";
      // Main invalidated our size revision before the write. Recheck the settled viewport and owner.
      if (ack === null && frameFocused() && !owned) schedule();
      return;
    }
    viewport.dataset.resizeAck = ack.columns + "x" + ack.rows;
    viewport.dataset.ackCount = String(Number(viewport.dataset.ackCount || 0) + 1);
    effective = viewport.dataset.resizeAck;
    if (serial !== revision && viewport.dataset.grid !== effective) lastRequest = "";
    if (serial === revision) {
      owned = ack.owned;
      viewport.dataset.gridOwned = String(owned);
    }
  });
  function paint() {
    if (!active) return;
    // The fixed creation options follow the last observed Rex grid, even in Gespenst's own ResizeObserver.
    if (dpr !== window.devicePixelRatio) { dpr = window.devicePixelRatio; term.resize(); }
    const layout = desired = measure();
    const visible = !!layout && !document.hidden;
    if (visible !== usable) { usable = visible; fitted(usable); }
    if (!visible || !layout) { lastRequest = ""; return; }
    const width = layout.width + "px", height = layout.height + "px", transform = `scale(${layout.scale})`;
    if (frame.style.width !== width) frame.style.width = width;
    if (frame.style.height !== height) frame.style.height = height;
    if (frame.style.transform !== transform) frame.style.transform = transform;
    const key = grid.columns + "x" + grid.rows;
    if (viewport.dataset.grid !== key) viewport.dataset.grid = key;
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
  doc.fonts?.addEventListener("loadingdone", () => { term.resize(); schedule(); }, options);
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
      const key = columns + "x" + rows;
      if (external !== owned || (effective && key !== effective && key !== viewport.dataset.grid)) lastRequest = "";
      viewport.dataset.gridCount = String(serial);
      owned = external;
      viewport.dataset.gridOwned = String(owned);
      if (columns !== grid.columns || rows !== grid.rows) {
        grid.columns = columns; grid.rows = rows;
        term.resize();
      }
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
