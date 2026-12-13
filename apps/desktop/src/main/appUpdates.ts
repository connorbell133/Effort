import type { AppUpdate } from "../../../../engine/node/src/shared/appUpdate.ts";

interface UpdateDriver {
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string; files?: { url: string; sha512: string }[] } } | null>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(): void;
}

export function createUpdateController(driver: UpdateDriver, changed: (value: AppUpdate) => void) {
  let state: AppUpdate = { phase: "idle" };
  let checking: Promise<void> | undefined;
  let candidateZip: string | undefined;
  let stagedZip: string | undefined;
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
      if (["downloading", "restarting", "install-error"].includes(state.phase)) return;
      const previous = state;
      const checkFailed = () => set(previous.phase === "ready"
        ? { phase: "ready", version: previous.version, offline: true }
        : { phase: "check-error" });
      set({ phase: "checking" });
      checking = driver.checkForUpdates().then(result => {
        if (!result) return checkFailed();
        if (!result.isUpdateAvailable) return set({ phase: "current" });
        const { version, files } = result.updateInfo;
        // Our arm64 feed publishes one ZIP. Only reuse the exact bytes still served by the native proxy.
        const zip = files?.length === 1 && files[0].url.endsWith("-arm64.zip") ? files[0] : undefined;
        candidateZip = zip?.sha512 ? JSON.stringify([version, zip.url, zip.sha512]) : undefined;
        set({ phase: candidateZip && candidateZip === stagedZip ? "ready" : "available", version });
      }).catch(error => {
        const empty = error?.code === "ERR_UPDATER_NO_PUBLISHED_VERSIONS" ||
          (error?.code === "ERR_XML_MISSED_ELEMENT" && error.message === "No published versions on GitHub");
        if (empty) set({ phase: "unpublished" });
        else checkFailed();
      }).finally(() => { checking = undefined; });
      return checking;
    },
    async download(version: string) {
      if (state.phase !== "available" && state.phase !== "download-error") return;
      if (version !== state.version) return;
      // MacUpdater can clear or replace the previous cached file even if this download subsequently fails.
      stagedZip = undefined;
      set({ phase: "downloading", version });
      try {
        await driver.downloadUpdate();
        stagedZip = candidateZip;
        set({ phase: "ready", version });
      } catch { set({ phase: "download-error", version }); }
    },
    restart(version: string) {
      if (state.phase !== "ready" || state.version !== version) return;
      set({ phase: "restarting", version: state.version });
      try { driver.quitAndInstall(); } catch { installError(); }
    },
    installError,
  };
}
