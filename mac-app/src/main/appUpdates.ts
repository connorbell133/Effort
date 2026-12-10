import type { AppUpdate } from "../shared/appUpdate.ts";

interface UpdateDriver {
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(): void;
}

export function createUpdateController(driver: UpdateDriver, changed: (value: AppUpdate) => void) {
  let state: AppUpdate = { phase: "idle" };
  let checking: Promise<void> | undefined;
  let deferredVersion: string | undefined;
  function notice(): AppUpdate {
    if ("version" in state && state.version === deferredVersion) return { phase: "idle" };
    return state;
  }
  function set(next: AppUpdate) { state = next; changed(notice()); }
  function installError() {
    if (state.phase === "restarting") set({ phase: "install-error", version: state.version });
  }
  return {
    state: () => state,
    notice,
    defer() {
      if (state.phase !== "available" && state.phase !== "ready" && state.phase !== "download-error") return;
      deferredVersion = state.version;
      changed(notice());
    },
    check(manual = false) {
      if (manual && deferredVersion) {
        deferredVersion = undefined;
        changed(notice());
      }
      if (checking) return checking;
      if (["downloading", "ready", "restarting", "install-error"].includes(state.phase)) return;
      set({ phase: "checking" });
      checking = driver.checkForUpdates().then(result => {
        if (!result) set({ phase: "check-error" });
        else if (result.isUpdateAvailable) set({ phase: "available", version: result.updateInfo.version });
        else set({ phase: "current" });
      }).catch(error => {
        const empty = error?.code === "ERR_UPDATER_NO_PUBLISHED_VERSIONS" ||
          (error?.code === "ERR_XML_MISSED_ELEMENT" && error.message === "No published versions on GitHub");
        set({ phase: empty ? "unpublished" : "check-error" });
      }).finally(() => { checking = undefined; });
      return checking;
    },
    async download() {
      if (state.phase !== "available" && state.phase !== "download-error") return;
      const { version } = state;
      set({ phase: "downloading", version });
      try {
        await driver.downloadUpdate();
        set({ phase: "ready", version });
      } catch { set({ phase: "download-error", version }); }
    },
    restart() {
      if (state.phase !== "ready") return;
      set({ phase: "restarting", version: state.version });
      try { driver.quitAndInstall(); } catch { installError(); }
    },
    installError,
  };
}
