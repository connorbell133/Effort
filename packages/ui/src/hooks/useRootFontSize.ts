// The root font size in px: what one rem is now. It changes with the browser's text zoom and with the interface font
// size setting (appearanceFonts.ts), neither of which resizes the window, so it is watched by observing a probe one
// rem wide rather than read once.
import { useSyncExternalStore } from "react";

import { observeResize } from "../lib/observeResize";
import { DEFAULT_REM } from "../rightPanelLayout";

const listeners = new Set<() => void>();
let rem = DEFAULT_REM;
let stop: (() => void) | null = null;

function read(): number {
  const size = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(size) && size > 0 ? size : DEFAULT_REM;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!stop) {
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    probe.dataset.remProbe = "";
    probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;inline-size:1rem;block-size:0;inset:0 auto auto 0";
    document.documentElement.append(probe);
    rem = read();
    const stopObserving = observeResize(probe, () => {
      const next = read();
      if (next === rem) return;
      rem = next;
      for (const notify of listeners) notify();
    });
    stop = () => {
      stopObserving();
      probe.remove();
    };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stop?.();
      stop = null;
    }
  };
}

const snapshot = () => (stop ? rem : typeof document === "undefined" ? DEFAULT_REM : read());
const serverSnapshot = () => DEFAULT_REM;

export function useRootFontSize(): number {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}
