import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, ipcMain, Notification, session, shell } from "electron";
import { registerDesktopUpdates } from "./desktopUpdates";
import { registerDesktopBurstConfirmation } from "./desktopBurstConfirmation";
import { registerBridge } from "./bridge";
import { registerDesktopIncidents } from "./desktopIncidents";
import { desktopDiagnostics } from "./desktopDiagnostics";
import { desktopOwner } from "./rexConnection";
import { isAppUrl, isExternalUrl } from "./links";
import { desktopUserData, profileInUse } from "./profile";

// The app is not a block: started from a Rex terminal it inherits REX_BLOCK, which `rex-effort burst` would record
// as the new burst's parent. The parent is only ever what the renderer asks for.
delete process.env.REX_BLOCK;
process.env.REX_EFFORT_BY = "app"; // who the effort's action log says ran what the app does (README: Action log)

// Private bridge services opt in with REX_EFFORT_WINDOWLESS_BRIDGE=1; normal desktop launches keep their windows.
const windowlessBridge = process.env.REX_EFFORT_WINDOWLESS_BRIDGE === "1";

// One desktop per profile (profile.ts): a checkout's run keeps its own folder, REX_EFFORT_USER_DATA picks another, and
// a second desktop on a folder already open hands over to the first. Set before Electron becomes ready: the
// single-instance lock lives in the userData folder.
const userData = desktopUserData({
  packaged: app.isPackaged, override: process.env.REX_EFFORT_USER_DATA, appData: app.getPath("appData"), name: app.name,
});
app.setPath("userData", userData);
const ownsProfile = app.requestSingleInstanceLock();
if (!ownsProfile) {
  console.error(profileInUse(userData, windowlessBridge));
  app.exit(windowlessBridge ? 1 : 0);
}
if (windowlessBridge) app.setActivationPolicy("prohibited");

const indexHtml = join(__dirname, "../renderer/index.html");
const appUrl = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(indexHtml).href;
const enableUpdates = app.isPackaged && process.platform === "darwin" && !windowlessBridge && !process.env.ELECTRON_RENDERER_URL;
let watchIncidents: ((win: BrowserWindow) => void) | undefined;
const diagnostics = desktopDiagnostics(app.getVersion(), async signal => {
  const owner = await desktopOwner("local", signal);
  return {
    ...owner,
    request: (op, params, timeoutMs) => owner.requestEngine(op, params as never, undefined, { timeoutMs }),
  };
});
const registerBurstConfirmationWindow = !windowlessBridge ? registerDesktopBurstConfirmation(ipcMain, appUrl, diagnostics) : undefined;

function open() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    // As t3code's DesktopWindow: traffic lights centred in the 52px workspace topbar.
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 52 / 2 - 7 },
    webPreferences: { preload: join(__dirname, "../preload/index.cjs"), additionalArguments: enableUpdates ? ["--effort-updates"] : [] },
  });
  watchIncidents?.(win);
  registerBurstConfirmationWindow?.(win.webContents);
  // Links never open app windows or replace the app: http(s) and mailto go to the system browser, the rest nowhere.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (isAppUrl(url, appUrl)) return;
    event.preventDefault();
    if (isExternalUrl(url)) void shell.openExternal(url);
  });
  // Electron grants every permission by default. Only the app's own page is granted any, and of capture devices only
  // the microphone (dictation): never the camera or the screen.
  session.defaultSession.setPermissionRequestHandler((wc, permission, grant, details) => {
    const own = isAppUrl(details.requestingUrl || wc.getURL(), appUrl);
    const media = permission !== "media" || ("mediaTypes" in details && (details.mediaTypes ?? []).every((t) => t === "audio"));
    grant(own && media);
  });
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(indexHtml);
}

// The renderer's notifications (lib/notifications.ts): IPC only, the HTTP bridge never serves these.
function reveal(win: BrowserWindow | null) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  app.focus({ steal: true });
}
ipcMain.handle("desktop:setBadgeCount", (_e, count: unknown) => {
  if (Number.isSafeInteger(count) && (count as number) >= 0) app.setBadgeCount(count as number);
});
// A native notification, not the renderer's HTML5 one: that fails silently when macOS refuses (UNErrorDomain 1, the
// app not allowed), this one says why. Answers null once shown, else the reason; a click reveals the window and
// tells the renderer which one (id).
const notes = new Set<Notification>(); // kept until closed, so a click still finds its handler
ipcMain.handle("desktop:notify", (e, id: unknown, title: unknown, body: unknown) => {
  if (typeof id !== "number" || typeof title !== "string" || typeof body !== "string") throw new Error("notify: id, title, body");
  return new Promise<string | null>((resolve) => {
    const n = new Notification({ title, body });
    notes.add(n);
    n.on("show", () => resolve(null));
    n.on("failed", (_ev, error) => (notes.delete(n), resolve(error)));
    n.on("close", () => notes.delete(n));
    n.on("click", () => {
      notes.delete(n);
      reveal(BrowserWindow.fromWebContents(e.sender));
      if (!e.sender.isDestroyed()) e.sender.send("desktop:notificationClick", id);
    });
    n.show();
    setTimeout(() => resolve(null), 5000); // neither event: take it as shown
  });
});

app.whenReady().then(() => {
  if (!ownsProfile) return;
  if (enableUpdates) registerDesktopUpdates(appUrl);
  if (!windowlessBridge) watchIncidents = registerDesktopIncidents(appUrl, diagnostics);
  registerBridge(diagnostics);
  if (!windowlessBridge) open();
});
// A second desktop started on this profile exits (above); this one comes forward in its place.
app.on("second-instance", () => {
  if (windowlessBridge) return;
  const [win] = BrowserWindow.getAllWindows();
  if (win) reveal(win);
  else if (app.isReady()) open();
});
app.on("activate", () => !windowlessBridge && (BrowserWindow.getAllWindows().length || open()));
app.on("window-all-closed", () => process.platform === "darwin" || app.quit());
