import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { INCIDENT_PREVIEW_CHANNEL, INCIDENT_RECORD_CHANNEL, addIncident, emptyIncidentPreview, parseIncidentPreview, parseRendererIncident, type IncidentEvent } from "@effort/ui/incidents";
import type { desktopDiagnostics } from "./desktopDiagnostics.ts";
import { trustedCredentialFrame } from "./setupBoundary.ts";
import { windowHealth } from "./windowHealth.ts";

export function registerDesktopIncidents(appUrl: string, diagnostics: ReturnType<typeof desktopDiagnostics>) {
  const version = app.getVersion();
  let local = emptyIncidentPreview("desktop");
  const record = (incident: IncidentEvent) => diagnostics.request("incident.record", incident)
    .catch(() => { local = addIncident(local, incident, version); });
  const watched = new WeakSet<Electron.WebContents>();
  let quitting = false;
  app.on("before-quit", event => {
    quitting = true;
    queueMicrotask(() => { if (event.defaultPrevented) quitting = false; });
  });
  const trusted = (event: IpcMainInvokeEvent) => watched.has(event.sender) &&
    trustedCredentialFrame(event.senderFrame, event.sender.mainFrame, event.senderFrame?.url ?? "", appUrl);
  ipcMain.handle(INCIDENT_RECORD_CHANNEL, async (event, input: unknown) => {
    if (!trusted(event)) return;
    const incident = parseRendererIncident(input);
    if (incident) await record(incident);
  });
  ipcMain.handle(INCIDENT_PREVIEW_CHANNEL, async event => {
    if (!trusted(event)) throw Error("Incident history requires the trusted app window.");
    try {
      const stored = parseIncidentPreview(await diagnostics.request("incident.read"), "desktop");
      return stored.incidents.length ? stored : local;
    } catch { return local; }
  });

  return (win: BrowserWindow) => {
    watched.add(win.webContents);
    const health = windowHealth(incident => { void record(incident); }, () => quitting);
    win.on("close", event => {
      health.close();
      queueMicrotask(() => { if (event.defaultPrevented) health.keepOpen(); });
    });
    win.once("closed", health.dispose);
    win.on("unresponsive", health.unresponsive);
    win.on("responsive", health.responsive);
    win.webContents.on("will-prevent-unload", event => {
      queueMicrotask(() => {
        if (event.defaultPrevented) return;
        quitting = false;
        health.keepOpen();
      });
    });
    win.webContents.on("render-process-gone", (_event, details) => health.exited(details.reason));
    win.webContents.on("preload-error", health.preloadFailed);
    win.webContents.on("did-start-loading", health.loading);
    win.webContents.on("did-finish-load", health.loaded);
    win.webContents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => health.loadFailed(code, isMainFrame));
  };
}
