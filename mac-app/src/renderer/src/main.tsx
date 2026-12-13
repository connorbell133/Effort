import { createBrowserHistory, createHashHistory, RouterProvider } from "@tanstack/react-router";
import posthog from "posthog-js";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startAppearance } from "./appInit";
import { IncidentBoundary } from "./components/IncidentBoundary";
import { isElectron } from "./env";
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

// React render errors never reach window.onerror (boundaries catch them), so forward them to PostHog here. The
// window error and unhandled rejection listeners are covered by capture_exceptions in the PostHogProvider options.
// posthog-js is initialized by PostHogProvider, so skip until it has loaded (the token may be missing).
function captureReactError(error: unknown, errorInfo?: { componentStack?: string }): void {
  if (posthog.__loaded) posthog.captureException(error, { componentStack: errorInfo?.componentStack });
}

createRoot(document.getElementById("root")!, {
  onCaughtError: (error, errorInfo) => {
    captureRendererFailure("renderer.boundary", error, "renderer.root");
    captureReactError(error, errorInfo);
  },
  onUncaughtError: (error, errorInfo) => {
    captureRendererFailure("renderer.error", error, "renderer.root");
    captureReactError(error, errorInfo);
  },
}).render(
  <StrictMode>
    <IncidentBoundary><RouterProvider router={router} /></IncidentBoundary>
  </StrictMode>,
);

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
