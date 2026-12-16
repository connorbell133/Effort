// A page's own scroller, put back where it was when the user comes back to that history entry (EFT-341). The app's
// pages scroll inside an element, not the window, so the browser's restoration on Back does nothing for them, and the
// router's would copy one page's offset onto the next page that has the same element. This keys each offset by the
// history entry, so Back and Forward restore it, and a new visit starts where the page puts it.
import { useLocation } from "@tanstack/react-router";
import { useCallback } from "react";

import { observeResize } from "../lib/observeResize";

/** Offsets by history entry; the oldest are dropped past this many. */
const KEEP = 100;
const offsets = new Map<string, number>();

function remember(entry: string, top: number) {
  offsets.delete(entry);
  offsets.set(entry, top);
  if (offsets.size > KEEP) offsets.delete(offsets.keys().next().value!);
}

/** The ref callback for a page's scroller. */
export function useRestoredScroll() {
  const entry = useLocation({ select: (location) => `${location.state.__TSR_key ?? location.href}\n${location.pathname}` });
  return useCallback((scroller: HTMLElement | null) => {
    if (!scroller) return undefined;
    const target = offsets.get(entry) ?? 0;
    // Until the page is tall enough to reach the offset (its data may still be loading), keep trying as it grows,
    // unless the user scrolls first.
    let restoring = target > 0;
    const stopRestoring = () => {
      restoring = false;
      stopGrowing?.();
      stopGrowing = undefined;
    };
    const tryRestore = () => {
      scroller.scrollTop = target;
      if (Math.abs(scroller.scrollTop - target) < 1) stopRestoring();
    };
    let stopGrowing: (() => void) | undefined;
    if (restoring) {
      const content = scroller.firstElementChild;
      stopGrowing = content ? observeResize(content, () => restoring && tryRestore()) : undefined;
      tryRestore();
    }
    const userScroll = () => restoring && stopRestoring();
    const onScroll = () => {
      if (!restoring) remember(entry, scroller.scrollTop);
    };
    scroller.addEventListener("wheel", userScroll, { passive: true });
    scroller.addEventListener("touchmove", userScroll, { passive: true });
    scroller.addEventListener("keydown", userScroll);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      stopRestoring();
      scroller.removeEventListener("wheel", userScroll);
      scroller.removeEventListener("touchmove", userScroll);
      scroller.removeEventListener("keydown", userScroll);
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [entry]);
}
