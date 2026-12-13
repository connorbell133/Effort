import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { flushTelemetry, traceOperation } from "../../../../engine/node/src/node/telemetry.ts";
import { recoveryAgentArgs } from "../../../../engine/node/src/shared/leadRecovery.ts";
import type { ProjectSelection } from "../../../../engine/node/src/shared/projectOpen.ts";
import { desktopSetupMethods } from "../../../../packages/gateway/index.ts";
import { setAppPath } from "./appPath.ts";
import { effortArgs } from "../../../../engine/node/src/adapters/args.ts";
import { bridgePort, startBridge } from "./bridgeServer.ts";
import { cli } from "./cli.ts";
import { handlers, launchProjectLead, setOpenPath } from "./handlers.ts";
import { createProjectFolder } from "./projectFolder.ts";
import { trustedCredentialFrame } from "./setupBoundary.ts";
import { registerTerminalBridge } from "./terminalBridge.ts";
import { sdkRelay } from "./sdkRelay.ts";

/** The desktop's bridge: the shared handlers (bridgeServer.ts) over IPC, and what only a desktop window can do. */
export function registerBridge() {
  setAppPath(app.getAppPath());
  setOpenPath((file) => shell.openPath(file));
  registerTerminalBridge(handlers.board);
  const bridge = startBridge({ ...sdkRelay, trace: (op, run) => traceOperation("client", op, run) });
  bridge.subscribe((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if ("patch" in event) win.webContents.send("rexEffort:patch", event.patch);
      else win.webContents.send("rexEffort:change", event);
    }
  });
  app.once("will-quit", (event) => {
    bridge.stop();
    const flushed = flushTelemetry();
    if (flushed) {
      event.preventDefault();
      void flushed.then(() => app.quit());
    }
  });
  const expected = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(join(__dirname, "../renderer/index.html")).href;
  ipcMain.handle("desktop:openRexApp", async (event) => {
    if (!trustedCredentialFrame(event.senderFrame, event.sender.mainFrame, event.senderFrame?.url ?? "", expected))
      throw Error("Opening Rex requires the trusted desktop main frame");
    await cli("/usr/bin/open", "-a", "Rex");
  });
  // A renderer may reopen only folders its own native chooser granted. A later selection does not
  // change the folder an earlier request or its Retry refers to.
  type Grant = { path: string; parent: boolean };
  const grants = new WeakMap<Electron.WebContents, Map<string, Grant>>();
  const grant = (sender: Electron.WebContents, path: string, parent = false) => {
    const folders = grants.get(sender) ?? new Map<string, Grant>();
    const ticket = randomUUID();
    folders.set(ticket, { path, parent }); grants.set(sender, folders);
    return { ticket, path };
  };
  const trusted = (event: Electron.IpcMainInvokeEvent) => {
    if (!trustedCredentialFrame(event.senderFrame, event.sender.mainFrame, event.senderFrame?.url ?? "", expected))
      throw Error("Project folders require the trusted desktop main frame.");
  };
  ipcMain.handle("desktop:projectGit", async (event, effort: string, project: string, initialize: boolean) => {
    trusted(event);
    const args = effortArgs(effort, "project-lead", "--json");
    if (initialize === true) {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win) throw Error("The project has no window.");
      const owner: ProjectSelection = JSON.parse(await cli("rex-effort", ...args, "--inspect"));
      if (owner.key !== project) throw Error("The project working folder changed.");
      const answer = await dialog.showMessageBox(win, { type: "question", buttons: ["Cancel", "Create base commit"],
        defaultId: 0, cancelId: 0, message: "Set up Git for parallel work?",
        detail: owner.root + "\n\nEffort will initialize Git if needed and create an empty first commit. Your files stay outside that commit." });
      if (answer.response === 1) return JSON.parse(await cli("rex-effort", ...args, "--initialize-git", "--project-key=" + project));
    }
    return JSON.parse(await cli("rex-effort", ...args, "--git-state"));
  });
  ipcMain.handle("desktop:chooseProjectFolder", async (event, mode: boolean | "parent") => {
    const empty = mode === true;
    trusted(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw Error("The project picker has no app window.");
    const picked = await dialog.showOpenDialog(win, {
      title: mode === "parent" ? "Choose a parent folder" : empty ? "Choose an empty folder" : "Open existing folder",
      buttonLabel: mode === "parent" ? "Use parent folder" : empty ? "Use empty folder" : "Open folder",
      properties: empty ? ["openDirectory", "createDirectory"] : ["openDirectory"],
    });
    const path = picked.filePaths[0];
    if (picked.canceled || !path) return null;
    if (empty && (await readdir(path)).length)
      throw Error("This folder contains files. Choose Open existing folder or select an empty folder.");
    if (empty) await access(path, constants.W_OK);
    return grant(event.sender, await realpath(path), mode === "parent");
  });
  ipcMain.handle("desktop:createProjectFolder", async (event, ticket: string, name: string) => {
    trusted(event);
    const parent = grants.get(event.sender)?.get(ticket);
    if (!parent?.parent) throw Error("Choose the parent folder again.");
    return grant(event.sender, await createProjectFolder(parent.path, name));
  });
  ipcMain.handle("desktop:projectFolder", async (event, ticket: string, action: string, project?: string, agent?: string) => {
    trusted(event);
    const folder = grants.get(event.sender)?.get(ticket);
    if (!folder || folder.parent) throw Error("Choose the project folder again.");
    const args = ["project-lead", "--repo=" + folder.path, "--json"];
    if (action === "inspect" || action === "provider")
      return JSON.parse(await cli("rex-effort", ...args, "--" + action));
    if (action !== "open" || typeof project !== "string" || !project) throw Error("Confirm the project working root.");
    return launchProjectLead(...args, "--project-key=" + project, ...recoveryAgentArgs(agent));
  });
  for (const [name, handler] of Object.entries(bridge.handlers) as [string, (...a: unknown[]) => Promise<unknown>][])
    ipcMain.handle(`rexEffort:${name}`, (e, ...args) => {
      const trusted = trustedCredentialFrame(e.senderFrame, e.sender.mainFrame, e.senderFrame?.url ?? "", expected);
      if (desktopSetupMethods.has(name) && !trusted) throw Error("Setup actions require the trusted desktop main frame");
      return trusted ? traceOperation("ipc", name, () => handler(...args)) : handler(...args);
    });
  // The built renderer (`pnpm build`), for a browser pointed at this port; dev keeps the Vite server and its proxy.
  bridge.listen(bridgePort(), join(__dirname, "../renderer"))
    .on("error", (e) => console.error(`bridge over HTTP: ${e.message}`)); // port taken: the app still runs, IPC only
}
