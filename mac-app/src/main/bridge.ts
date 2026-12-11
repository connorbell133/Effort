import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { recoveryAgentArgs } from "../shared/leadRecovery.ts";
import { desktopSetupMethods } from "../shared/setup.ts";
import { setAppPath } from "./appPath.ts";
import { bridgePort, startBridge } from "./bridgeServer.ts";
import { cli } from "./cli.ts";
import { handlers, launchProjectLead, setOpenPath } from "./handlers.ts";
import { trustedCredentialFrame } from "./setupBoundary.ts";
import { registerTerminalBridge } from "./terminalBridge.ts";

/** The desktop's bridge: the shared handlers (bridgeServer.ts) over IPC, and what only a desktop window can do. */
export function registerBridge() {
  setAppPath(app.getAppPath());
  setOpenPath((file) => shell.openPath(file));
  registerTerminalBridge(handlers.board);
  const bridge = startBridge();
  bridge.subscribe((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if ("patch" in event) win.webContents.send("rexEffort:patch", event.patch);
      else win.webContents.send("rexEffort:change", event);
    }
  });
  app.on("will-quit", bridge.stop);
  const expected = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(join(__dirname, "../renderer/index.html")).href;
  const selectedFolders = new WeakMap<Electron.WebContents, string>();
  ipcMain.handle("desktop:openRexApp", async (event) => {
    if (!trustedCredentialFrame(event.senderFrame, event.sender.mainFrame, event.senderFrame?.url ?? "", expected))
      throw Error("Opening Rex requires the trusted desktop main frame");
    await cli("/usr/bin/open", "-a", "Rex");
  });
  ipcMain.handle("desktop:addProject", async (event, retry?: boolean, agent?: string) => {
    if (!trustedCredentialFrame(event.senderFrame, event.sender.mainFrame, event.senderFrame?.url ?? "", expected))
      throw Error("Adding a project requires the trusted desktop main frame");
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw Error("The project picker has no app window");
    let folder = selectedFolders.get(event.sender);
    if (retry !== true) {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, {
        title: "Add project", buttonLabel: "Add project", properties: ["openDirectory"],
      });
      if (canceled || !filePaths[0]) return null;
      folder = filePaths[0];
      selectedFolders.set(event.sender, folder);
    }
    if (!folder) throw Error("Choose the project folder again.");
    return launchProjectLead("project-lead", `--repo=${folder}`, ...recoveryAgentArgs(agent), "--json");
  });
  for (const [name, handler] of Object.entries(bridge.handlers) as [string, (...a: unknown[]) => Promise<unknown>][])
    ipcMain.handle(`rexEffort:${name}`, (e, ...args) => {
      if (desktopSetupMethods.has(name)) {
        if (!trustedCredentialFrame(e.senderFrame, e.sender.mainFrame, e.senderFrame?.url ?? "", expected)) throw Error("Setup actions require the trusted desktop main frame");
      }
      return handler(...args);
    });
  // The built renderer (`pnpm build`), for a browser pointed at this port; dev keeps the Vite server and its proxy.
  bridge.listen(bridgePort(), join(__dirname, "../renderer"))
    .on("error", (e) => console.error(`bridge over HTTP: ${e.message}`)); // port taken: the app still runs, IPC only
}
