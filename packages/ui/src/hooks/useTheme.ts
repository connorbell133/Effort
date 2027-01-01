// Ported from t3code apps/web/src/hooks/useTheme.ts: theme palettes, halves, custom themes, previews,
// browser theme-color and desktop theme sync are dropped. It keeps the appearance mode (system, light,
// dark, glass) in localStorage and toggles the `dark` class with transitions suppressed. Glass is the dark
// theme with the `glass` class beside it (index.css).
import { useSyncExternalStore } from "react";

export type ThemeAppearance = "light" | "dark";
export type ThemePreferenceMode = ThemeAppearance | "system" | "glass";

const STORAGE_KEY = "rex-effort:theme-appearance-mode";
const MEDIA_QUERY = "(prefers-color-scheme: dark)";

let listeners: Array<() => void> = [];
let lastSnapshot: { appearanceMode: ThemePreferenceMode; resolvedTheme: ThemeAppearance } | null = null;

function emitChange() {
  lastSnapshot = null;
  for (const listener of listeners) listener();
}

function getSystemDark() {
  return typeof window.matchMedia === "function" && window.matchMedia(MEDIA_QUERY).matches;
}

function isThemePreferenceMode(value: string | null): value is ThemePreferenceMode {
  return value === "system" || value === "light" || value === "dark" || value === "glass";
}

export function readAppearanceModePreference(): ThemePreferenceMode {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return isThemePreferenceMode(raw) ? raw : "system";
  } catch {
    return "system";
  }
}

function resolve(appearanceMode: ThemePreferenceMode): ThemeAppearance {
  if (appearanceMode === "system") return getSystemDark() ? "dark" : "light";
  return appearanceMode === "glass" ? "dark" : appearanceMode;
}

function applyTheme({ suppressTransitions = false } = {}) {
  const mode = readAppearanceModePreference();
  const resolvedAppearance = resolve(mode);
  if (suppressTransitions) document.documentElement.classList.add("no-transitions");
  document.documentElement.classList.toggle("dark", resolvedAppearance === "dark");
  document.documentElement.classList.toggle("glass", mode === "glass");
  if (suppressTransitions) {
    // Force a reflow so the no-transitions class takes effect before removal
    void document.documentElement.offsetHeight;
    requestAnimationFrame(() => {
      document.documentElement.classList.remove("no-transitions");
    });
  }
}

function getSnapshot() {
  if (lastSnapshot) return lastSnapshot;
  const appearanceMode = readAppearanceModePreference();
  lastSnapshot = { appearanceMode, resolvedTheme: resolve(appearanceMode) };
  return lastSnapshot;
}

function handleSystemAppearanceChange() {
  if (readAppearanceModePreference() !== "system") return;
  applyTheme({ suppressTransitions: true });
  emitChange();
}

function handleStorageChange(e: StorageEvent) {
  if (e.key !== STORAGE_KEY && e.key !== null) return;
  applyTheme({ suppressTransitions: true });
  emitChange();
}

/** Applies the stored mode and follows the system and other windows. Call once at startup. */
export function startTheme(): void {
  applyTheme();
  window.matchMedia(MEDIA_QUERY).addEventListener("change", handleSystemAppearanceChange);
  window.addEventListener("storage", handleStorageChange);
}

function subscribe(listener: () => void): () => void {
  listeners.push(listener);
  return () => {
    listeners = listeners.filter((l) => l !== listener);
  };
}

export function setAppearanceMode(nextAppearanceMode: ThemePreferenceMode): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, nextAppearanceMode);
  } catch (cause) {
    console.error("Could not save the appearance mode.", cause);
    return false;
  }
  applyTheme({ suppressTransitions: true });
  emitChange();
  return true;
}

export function useTheme() {
  const { appearanceMode, resolvedTheme } = useSyncExternalStore(subscribe, getSnapshot);
  return { appearanceMode, resolvedTheme, setAppearanceMode } as const;
}
