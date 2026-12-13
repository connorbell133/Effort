import { app, BrowserWindow, dialog, ipcMain, Menu, MenuItem } from "electron";
import type { IpcMainInvokeEvent } from "electron";
import { MacUpdater } from "electron-updater/out/MacUpdater.js";
import { updateAction, updateMessage } from "../../../../engine/node/src/shared/appUpdate";
import { createUpdateController } from "./appUpdates";
import { trustedCredentialFrame } from "./setupBoundary";

export function registerDesktopUpdates(appUrl: string) {
  const updater = new MacUpdater();
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  const updates = createUpdateController(updater, value => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.webContents.mainFrame.url.split("#")[0] === appUrl) win.webContents.send("desktop:update:changed", value);
    }
  });
  updater.on("error", () => updates.installError());
  function trusted(event: IpcMainInvokeEvent) {
    if (!trustedCredentialFrame(event.senderFrame, event.sender.mainFrame, event.senderFrame?.url ?? "", appUrl)) {
      throw Error("Updates require the Effort desktop window.");
    }
  }
  ipcMain.handle("desktop:update:state", event => { trusted(event); return updates.notice(); });
  ipcMain.handle("desktop:update:download", (event, version) => { trusted(event); return updates.download(version); });
  ipcMain.handle("desktop:update:defer", event => { trusted(event); updates.defer(); });
  ipcMain.handle("desktop:update:restart", (event, version) => { trusted(event); updates.restart(version); });

  const menu = Menu.getApplicationMenu();
  const appMenu = menu?.items[0]?.submenu;
  if (appMenu && menu) {
    // Keep the package identity and its existing profile. Only the native menu uses the product name.
    menu.items[0].label = "Effort";
    for (const item of appMenu.items) {
      if (item.label.includes(app.name)) item.label = item.label.replace(app.name, "Effort");
    }
    app.setAboutPanelOptions({ applicationName: "Effort" });
    const checkItem = new MenuItem({
      label: "Check for Updates…",
      click: async () => {
        checkItem.enabled = false;
        try {
          await updates.check(true);
          const state = updates.state();
          const action = updateAction(state);
          const { response } = await dialog.showMessageBox({
            type: "info", title: "Effort Updates", message: updateMessage(state),
            buttons: action ? ["Later", action] : ["OK"], defaultId: 0, cancelId: 0,
          });
          if (action && response === 0 && updates.state() === state) updates.defer();
          if (response === 1 && updates.state() === state) {
            if (state.phase === "ready") updates.restart(state.version);
            else if ("version" in state) await updates.download(state.version);
          }
        } finally { checkItem.enabled = true; }
      },
    });
    appMenu.insert(1, checkItem);
    Menu.setApplicationMenu(menu);
  }
  void updates.check();
  const timer = setInterval(() => void updates.check(), 4 * 60 * 60 * 1000);
  timer.unref();
  app.once("will-quit", () => clearInterval(timer));
}
