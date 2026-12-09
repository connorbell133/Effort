import { gridScale } from "./terminalLayout.ts";
import type { GespenstTerminal } from "@gespenst/core";

// Measure the actual drawable surface after the child and parent have both laid out.
export function fittedSurface(viewport: HTMLElement, frame: HTMLIFrameElement, term: GespenstTerminal,
  grid: { columns: number; rows: number }) {
  const doc = frame.contentDocument;
  const canvas = doc?.querySelector<HTMLCanvasElement>(".gespenst__text");
  if (!canvas || !doc || doc.fonts?.status === "loading" || document.hidden) return "";
  const g = term.geometry, dpr = Math.max(1, window.devicePixelRatio || 1);
  const width = grid.columns * g.cellWidthPx, height = grid.rows * g.cellHeightPx;
  if (g.cols !== grid.columns || g.rows !== grid.rows || canvas.width !== width || canvas.height !== height) return "";
  const view = viewport.getBoundingClientRect(), outer = frame.getBoundingClientRect(), inner = canvas.getBoundingClientRect();
  if (Math.min(view.width, view.height, width, height) <= 0) return "";
  const w = width / dpr, h = height / dpr, scale = gridScale(view.width, view.height, w, h);
  // Chromium rounds the iframe's inner viewport to integral CSS pixels.
  if (Math.abs(doc.documentElement.clientWidth - w) > 1 || Math.abs(doc.documentElement.clientHeight - h) > 1 ||
      Math.abs(inner.width - w) > 0.1 || Math.abs(inner.height - h) > 0.1 ||
      Math.abs(inner.x) > 0.1 || Math.abs(inner.y) > 0.1 ||
      Math.abs(outer.left - view.left) > 1 || Math.abs(outer.top - view.top) > 1 ||
      Math.abs(outer.width - w * scale) > 1 || Math.abs(outer.height - h * scale) > 1) return "";
  return [grid.columns, grid.rows, width, height, dpr, view.width, view.height].join("/");
}

// A draw and consecutive matching frame boundaries are required for this exact layout.
export function terminalFrame(measure: () => string, draw: () => Promise<void>,
  display: (visible: boolean) => void, fail: (error: unknown) => void, paintComplete: () => boolean) {
  let eligible = false, active = true, shown = false, drawing = false;
  let signature = "", revision = 0, rendered = -1, frames = 0, scheduled = 0;
  function schedule() {
    if (!scheduled) scheduled = requestAnimationFrame(() => { scheduled = 0; check(true); });
  }
  function check(boundary: boolean) {
    if (!active) return;
    const current = eligible ? measure() : "";
    if (signature !== current) {
      signature = current; revision++; frames = 0;
      if (shown) { shown = false; display(false); }
    }
    if (!current || shown) return;
    if (rendered !== revision) {
      if (drawing) return;
      drawing = true;
      const version = revision;
      void draw().then(() => {
        drawing = false;
        if (!active) return;
        rendered = version;
        schedule();
      }, fail);
    } else if (!paintComplete()) {
      frames = 0;
    } else if (boundary && ++frames >= 2) {
      shown = true; display(true);
    } else schedule();
  }
  return {
    update(allowed: boolean) { eligible = allowed; check(false); },
    painted() { if (!shown) check(false); },
    ready() { check(false); return active && shown; },
    close() { active = false; cancelAnimationFrame(scheduled); },
  };
}
