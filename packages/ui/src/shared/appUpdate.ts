export type AppUpdate =
  | { phase: "idle" | "checking" | "unpublished" | "current" | "check-error" }
  | { phase: "ready"; version: string; offline?: true }
  | { phase: "available" | "downloading" | "restarting" | "download-error" | "install-error"; version: string };

export interface DesktopUpdates {
  state(): Promise<AppUpdate>;
  download(version: string): Promise<void>;
  defer(): Promise<void>;
  restart(version: string): Promise<void>;
  onChange(cb: (state: AppUpdate) => void): () => void;
}

export function updateMessage(state: AppUpdate): string {
  switch (state.phase) {
    case "available": return `Effort ${state.version} is available`;
    case "ready": return state.offline ? `Couldn’t check for a newer release. Effort ${state.version} is ready.` : `Effort ${state.version} is ready`;
    case "downloading": return `Downloading Effort ${state.version}…`;
    case "restarting": return "Preparing to restart Effort…";
    case "download-error": return "Update download failed";
    case "install-error": return "Installation failed. Reopen Effort and try again.";
    case "check-error": return "Couldn’t check for updates. Check your connection and try again.";
    case "unpublished": return "No public Effort release is available yet.";
    case "current": return "Effort is up to date.";
    default: return "Checking for updates…";
  }
}

export function updateAction(state: AppUpdate) {
  switch (state.phase) {
    case "available": return "Download update";
    case "download-error": return "Retry download";
    case "ready": return "Restart to update";
  }
}
