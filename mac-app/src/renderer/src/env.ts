import type { NativeTerminal } from "../../shared/terminal";
import type { NewEffort } from "../../shared/effort";
declare global {
  interface Window {
    /** The desktop app's own calls (preload): not Bridge methods, so never served over HTTP. */
    desktopBridge?: {
      platform: string;
      updates?: import("../../shared/appUpdate").DesktopUpdates;
      terminal?: NativeTerminal;
      openRexApp?(): Promise<void>;
      addProject?(retry?: boolean, agent?: "claude" | "codex"): Promise<NewEffort | null>;
      /** The dock badge: Needs you across efforts; 0 clears it. */
      setBadgeCount(count: number): Promise<void>;
      /** A native notification; null once shown, else why not (macOS has not allowed the app). */
      notify(title: string, body: string, onClick: () => void): Promise<string | null>;
    };
  }
}

export const isElectron = typeof window !== "undefined" && window.desktopBridge !== undefined;
