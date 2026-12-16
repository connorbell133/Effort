import { createBrowserHistory, createHashHistory, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startAppearance } from "./appInit";
import { IncidentBoundary } from "./components/IncidentBoundary";
import { isElectron } from "./env";
import { whenKnown } from "./lib/bridge";
import { captureRendererFailure } from "./lib/incidents";
import { startNotifications } from "./lib/notifications";
import { getRouter } from "./router";
import "./index.css";

// Theme (Settings > Appearance), fonts and chat width, before the first render.
startAppearance();

// As t3code's appInit: Electron loads a file, so it routes on the hash.
const router = getRouter(isElectron ? createHashHistory() : createBrowserHistory());

// Inbox items as notifications, the dock badge and the tab title's count (Settings > Notifications).
startNotifications(router);

// Mount once the client is known: every `api.x` check then answers for this client (lib/bridge.ts). A browser waits
// for one /bridge request, which its first reads would wait for anyway.
void whenKnown().then(() => createRoot(document.getElementById("root")!, {
  onCaughtError: error => captureRendererFailure("renderer.boundary", error, "renderer.root"),
  onUncaughtError: error => captureRendererFailure("renderer.error", error, "renderer.root"),
}).render(
  <StrictMode>
    <IncidentBoundary><RouterProvider router={router} /></IncidentBoundary>
  </StrictMode>,
));

// Dev over Tailscale: Safari (iPhone or Mac) freezes a background tab and can restore it from the back-forward cache
// with a dead HMR socket, so code changes stop arriving and the page shows old code. Reload when that happened.
if (import.meta.hot) {
  let lost = false;
  import.meta.hot.on("vite:ws:disconnect", () => void (lost = true));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && lost) location.reload();
  });
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) location.reload();
  });
}
