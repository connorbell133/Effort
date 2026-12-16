/** Where a browser page stands with its host's bridge, before the app can mount (lib/httpBridge.ts). */
export type BridgeStatus =
  | { state: "connecting" }
  | { state: "unreachable"; error: string; retryInMs: number; retry: () => void }
  /** The page's origin has no bridge (a static server, the dev server with no /bridge proxy). */
  | { state: "absent" }
  | { state: "connected" };

/** A first attempt that answers within this time shows nothing at all. */
const QUIET_MS = 800;
let panel: HTMLElement | null = null;
let quiet: ReturnType<typeof setTimeout> | undefined;
let countdown: ReturnType<typeof setInterval> | undefined;

/** The page's text for a status, for the panel and its tests. null: nothing to show. */
export function bridgeStatusText(status: BridgeStatus, now = Date.now(), retryAt = now): { title: string; detail: string } | null {
  switch (status.state) {
    case "connected":
      return null;
    case "connecting":
      return { title: "Connecting to Effort…", detail: "Waiting for this host's Effort bridge to answer." };
    case "unreachable": {
      const seconds = Math.max(0, Math.ceil((retryAt - now) / 1000));
      const error = /[.!?]$/.test(status.error) ? status.error : `${status.error}.`;
      return { title: "Can't reach Effort on this host", detail: `${error} Trying again ${seconds ? `in ${seconds} s` : "now"}.` };
    }
    case "absent":
      return {
        title: "No Effort host here",
        detail: "This page is not served by an Effort host, so there is nothing to show. Open it from rex-effort serve --http or the Effort app, or add ?sample to the address to look around with sample data.",
      };
  }
}

/** Shows the status in place of the app, which mounts once the bridge is known. */
export function showBridgeStatus(status: BridgeStatus) {
  if (typeof document === "undefined") return;
  clearTimeout(quiet);
  clearInterval(countdown);
  if (status.state === "connected") {
    panel?.remove();
    panel = null;
    return;
  }
  // The first look usually answers at once: say nothing unless it takes a moment.
  if (status.state === "connecting" && !panel) {
    quiet = setTimeout(() => render(status), QUIET_MS);
    return;
  }
  render(status);
}

function render(status: BridgeStatus) {
  if (!panel) {
    panel = document.createElement("div");
    panel.setAttribute("role", "status");
    panel.dataset.bridgeStatus = "";
    panel.className = "fixed inset-0 z-50 grid place-items-center bg-background p-6 text-foreground";
    document.body.append(panel);
  }
  panel.dataset.state = status.state;
  const retryAt = Date.now() + (status.state === "unreachable" ? status.retryInMs : 0);
  const box = document.createElement("div");
  box.className = "flex max-w-md flex-col gap-2 text-center";
  const title = document.createElement("h1");
  title.className = "font-medium text-lg";
  const detail = document.createElement("p");
  detail.className = "text-muted-foreground text-sm";
  const paint = () => {
    const text = bridgeStatusText(status, Date.now(), retryAt);
    title.textContent = text?.title ?? "";
    detail.textContent = text?.detail ?? "";
  };
  paint();
  box.append(title, detail);
  if (status.state === "unreachable") {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Try again now";
    retry.className = "mx-auto mt-2 h-8 rounded-md border px-3 text-sm";
    retry.onclick = () => status.retry();
    box.append(retry);
    countdown = setInterval(paint, 1000);
  }
  panel.replaceChildren(box);
}
