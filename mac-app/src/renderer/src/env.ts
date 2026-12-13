import type { NativeTerminal } from "../../../../engine/node/src/shared/terminal";
import type { NewEffort } from "../../../../engine/node/src/shared/effort";
import type { BurstConfirmationMetric } from "../../../../engine/node/src/shared/burstConfirmationMetrics";
declare global {
  interface Window {
    /** The desktop app's own calls (preload): not Bridge methods, so never served over HTTP. */
    desktopBridge?: {
      platform: string;
      recordBurstConfirmation?(value: BurstConfirmationMetric): Promise<void>;
      updates?: import("../../../../engine/node/src/shared/appUpdate").DesktopUpdates;
      terminal?: NativeTerminal;
      openRexApp?(): Promise<void>;
      projectGit?(effort: string, project: string, initialize: boolean): Promise<"plain" | "unborn" | "ready" | "workspace">;
      createProjectFolder?(ticket: string, name: string): Promise<{ ticket: string; path: string }>;
      chooseProjectFolder?(empty: boolean | "parent"): Promise<{ ticket: string; path: string } | null>;
      inspectFolder?(ticket: string): Promise<import("../../../../engine/node/src/shared/projectOpen").ProjectSelection>;
      folderProvider?(ticket: string): Promise<{ agent: string; existing: boolean }>;
      openFolder?(ticket: string, key: string, agent?: "claude" | "codex"): Promise<NewEffort>;
      /** The dock badge: Needs you across efforts; 0 clears it. */
      setBadgeCount(count: number): Promise<void>;
      /** A native notification; null once shown, else why not (macOS has not allowed the app). */
      notify(title: string, body: string, onClick: () => void): Promise<string | null>;
    };
  }
}

export const isElectron = typeof window !== "undefined" && window.desktopBridge !== undefined;
