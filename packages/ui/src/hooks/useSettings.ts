// Ported from t3code apps/web/src/hooks/useSettings.ts: the server/scoped settings, Effect schemas and atom
// registry are dropped. What is left is the client (this device) settings the Appearance page edits,
// kept under t3code's setting names in localStorage. Notifications (Settings > Notifications) are this device's too.
import { useSyncExternalStore } from "react";

export type ChatWidth = "comfortable" | "wide" | "full";

export interface ClientSettings {
  readonly chatWidth: ChatWidth;
  readonly fontFamilySans: string;
  readonly fontFamilyCode: string;
  readonly fontSizeInterface: number;
  readonly fontSizeCode: number;
  readonly fontSmoothing: boolean;
  /** System notifications when an inbox item appears; in a browser they also need its permission. */
  readonly notifications: boolean;
  readonly notifyAsk: boolean;
  readonly notifyDone: boolean;
  readonly notifyMerge: boolean;
}

// The bounds and defaults of @t3tools/contracts/settings.
export const MIN_INTERFACE_FONT_SIZE = 12;
export const MAX_INTERFACE_FONT_SIZE = 20;
export const MIN_CODE_FONT_SIZE = 10;
export const MAX_CODE_FONT_SIZE = 18;

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = {
  chatWidth: "comfortable",
  fontFamilySans: "",
  fontFamilyCode: "",
  fontSizeInterface: 16,
  fontSizeCode: 13,
  fontSmoothing: true,
  notifications: true,
  notifyAsk: true,
  notifyDone: true,
  notifyMerge: true,
};

const STORAGE_KEY = "rex-effort:client-settings";
const listeners = new Set<() => void>();
let snapshot: ClientSettings | null = null;

function read(): ClientSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<ClientSettings>;
    return { ...DEFAULT_CLIENT_SETTINGS, ...stored };
  } catch {
    return DEFAULT_CLIENT_SETTINGS;
  }
}

export function getClientSettings(): ClientSettings {
  return (snapshot ??= read());
}

export function subscribeClientSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function updateClientSettings(patch: Partial<ClientSettings>): void {
  snapshot = { ...getClientSettings(), ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch (error) {
    console.error("Could not save client settings.", error);
  }
  for (const listener of listeners) listener();
}

// Another window changed them.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    snapshot = null;
    for (const listener of listeners) listener();
  });
}

export function useClientSettings(): ClientSettings;
export function useClientSettings<T>(select: (settings: ClientSettings) => T): T;
export function useClientSettings<T>(select?: (settings: ClientSettings) => T) {
  const settings = useSyncExternalStore(subscribeClientSettings, getClientSettings);
  return select ? select(settings) : settings;
}

export const useUpdateClientSettings = () => updateClientSettings;
