import { contextBridge, ipcRenderer } from "electron";
import { bridgeMethods } from "../../../../engine/node/src/shared/bridgeMethods";
import type { Bridge, Change, Patch } from "../../../../engine/node/src/shared/effort";
import { INCIDENT_PREVIEW_CHANNEL, INCIDENT_RECORD_CHANNEL, parseRendererIncident, type IncidentBridge } from "../../../../engine/node/src/shared/incidents";
import { BURST_CONFIRMATION_CHANNEL, type BurstConfirmationMetric } from "../../../../engine/node/src/shared/burstConfirmationMetrics";

const bridge: Bridge = {
  ...bridgeMethods((name, ...args) => ipcRenderer.invoke(`rexEffort:${name}`, ...args)),
  onChange(cb) {
    const listener = (_e: unknown, change: Change) => cb(change);
    ipcRenderer.on("rexEffort:change", listener);
    return () => ipcRenderer.removeListener("rexEffort:change", listener);
  },
  onPatch(cb) {
    const listener = (_e: unknown, p: Patch) => cb(p);
    ipcRenderer.on("rexEffort:patch", listener);
    return () => ipcRenderer.removeListener("rexEffort:patch", listener);
  },
};

// Click handlers of notifications shown through desktop:notify, by id.
const clicks = new Map<number, () => void>();
let nextNote = 0;
ipcRenderer.on("desktop:notificationClick", (_e, id: number) => {
  clicks.get(id)?.();
  clicks.delete(id);
});

contextBridge.exposeInMainWorld("desktopBridge", {
  platform: process.platform,
  ...(process.isMainFrame ? { recordBurstConfirmation: (value: BurstConfirmationMetric) => ipcRenderer.invoke(BURST_CONFIRMATION_CHANNEL, value) } : {}),
  ...(process.isMainFrame && process.argv.includes("--effort-updates") ? { updates: {
    state: () => ipcRenderer.invoke("desktop:update:state"),
    download: (version: string) => ipcRenderer.invoke("desktop:update:download", version),
    defer: () => ipcRenderer.invoke("desktop:update:defer"),
    restart: (version: string) => ipcRenderer.invoke("desktop:update:restart", version),
    onChange(cb: (value: import("../../../../engine/node/src/shared/appUpdate").AppUpdate) => void) {
      const listener = (_event: unknown, value: import("../../../../engine/node/src/shared/appUpdate").AppUpdate) => cb(value);
      ipcRenderer.on("desktop:update:changed", listener);
      return () => ipcRenderer.removeListener("desktop:update:changed", listener);
    },
  } } : {}),
  projectGit: (effort: string, project: string, initialize: boolean) => ipcRenderer.invoke("desktop:projectGit", effort, project, initialize),
  createProjectFolder: (ticket: string, name: string) => ipcRenderer.invoke("desktop:createProjectFolder", ticket, name),
  chooseProjectFolder: (empty: boolean | "parent") => ipcRenderer.invoke("desktop:chooseProjectFolder", empty),
  inspectFolder: (ticket: string) => ipcRenderer.invoke("desktop:projectFolder", ticket, "inspect"),
  folderProvider: (ticket: string) => ipcRenderer.invoke("desktop:projectFolder", ticket, "provider"),
  openFolder: (ticket: string, key: string, agent?: string) => ipcRenderer.invoke("desktop:projectFolder", ticket, "open", key, agent),
  openRexApp: () => ipcRenderer.invoke("desktop:openRexApp"),
  terminal: Object.fromEntries(["open", "refresh", "read", "input", "size", "resize", "close"].map(method => [
    method, (...args: unknown[]) => ipcRenderer.invoke(`desktop:terminal:${method}`, ...args),
  ])),
  setBadgeCount: (count: number) => ipcRenderer.invoke("desktop:setBadgeCount", count),
  notify(title: string, body: string, onClick: () => void): Promise<string | null> {
    const id = ++nextNote;
    clicks.set(id, onClick);
    return ipcRenderer.invoke("desktop:notify", id, title, body);
  },
});
contextBridge.exposeInMainWorld("rexEffort", bridge);
if (process.isMainFrame) {
  const incidents: IncidentBridge = {
    async record(event) {
      const safe = parseRendererIncident(event);
      if (safe) await ipcRenderer.invoke(INCIDENT_RECORD_CHANNEL, safe);
    },
    preview: () => ipcRenderer.invoke(INCIDENT_PREVIEW_CHANNEL),
  };
  contextBridge.exposeInMainWorld("effortIncidents", incidents);
}
