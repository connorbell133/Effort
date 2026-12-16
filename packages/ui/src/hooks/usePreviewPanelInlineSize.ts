// Ported from t3code apps/web/src/hooks/usePreviewPanelInlineSize.ts: default and minimum widths suit a list panel.
import { useState } from "react";


import { type ResizableWidthHandlers, useResizableWidth } from "./useResizableWidth";
import { observeResize } from "../lib/observeResize";
import { RIGHT_PANEL_DEFAULT_WIDTH_REM, rightPanelMaxWidth, rightPanelMinWidth } from "../rightPanelLayout";
import { useRootFontSize } from "./useRootFontSize";

export interface PreviewPanelInlineSize {
  readonly width: number;
  readonly handlers: ResizableWidthHandlers;
  /** Ref-callback body for the panel host: measures the row the panel shares. */
  readonly observeRow: (host: HTMLElement) => () => void;
}

const PREVIEW_PANEL_WIDTH_STORAGE_KEY = "rex-effort:right-panel-width";

export function usePreviewPanelInlineSize(
  options: {
    readonly enabled?: boolean | undefined;
    readonly widthStorageKey?: string | undefined;
    readonly defaultWidth?: number | undefined;
    readonly container?: HTMLElement | null | undefined;
  } = {},
): PreviewPanelInlineSize {
  const enabled = options.enabled ?? true;
  const container = options.container;
  // Widths scale with the text (rightPanelLayout.ts), so the bounds are re-derived when one rem changes.
  const rem = useRootFontSize();
  const [space, setSpace] = useState<{ viewport: number; row?: number }>(() => ({
    viewport: typeof window === "undefined" ? 1280 : window.innerWidth,
  }));
  const maxWidth = rightPanelMaxWidth(space.viewport, space.row, rem);
  const { width, handlers } = useResizableWidth({
    storageKey: options.widthStorageKey ?? PREVIEW_PANEL_WIDTH_STORAGE_KEY,
    defaultWidth: options.defaultWidth ?? RIGHT_PANEL_DEFAULT_WIDTH_REM * rem,
    minWidth: rightPanelMinWidth(rem),
    maxWidth,
    edge: "left",
  });
  const observeRow = (host: HTMLElement) => {
    const row = container ?? (enabled ? host.parentElement : null) ?? null;
    // Ref callbacks run before paint, so the width is clamped without an over-wide
    // flash on mount. Only the derived cap is stored: the row resizes every frame
    // of a sidebar drag, but an unchanged size skips re-rendering the owner.
    const measure = () => {
      const viewport = window.innerWidth, rowWidth = row?.clientWidth;
      setSpace((prev) => (prev.viewport === viewport && prev.row === rowWidth ? prev : { viewport, ...(rowWidth === undefined ? {} : { row: rowWidth }) }));
    };
    measure();
    let frame = 0;
    const onResize = () => {
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    window.addEventListener("resize", onResize);
    const stopObserving = row ? observeResize(row, measure) : undefined;
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame !== 0) window.cancelAnimationFrame(frame);
      stopObserving?.();
    };
  };
  return { width, handlers, observeRow };
}
