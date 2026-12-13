import packageInfo from "../../../desktop/package.json";
import {
  addIncident, emptyIncidentPreview, INCIDENT_FILE_BYTES, INCIDENT_STORAGE_KEY,
  parseIncidentPreview, parseRendererIncident,
  type IncidentBridge, type IncidentCorrelation, type IncidentPreview, type RendererFailureCode, type RendererFrame, type RendererIncident,
} from "../../../../engine/node/src/shared/incidents";

declare global {
  interface Window { effortIncidents?: IncidentBridge }
}

const browserBuild = packageInfo.version;
let browserPreview = emptyIncidentPreview("browser");
let volatile = false;

function readBrowserIncidents() {
  if (volatile) return browserPreview;
  try {
    const text = window.localStorage.getItem(INCIDENT_STORAGE_KEY);
    if (text && text.length <= INCIDENT_FILE_BYTES) browserPreview = parseIncidentPreview(JSON.parse(text), "browser");
  } catch { /* The bounded in-memory fallback stays available. */ }
  return browserPreview;
}

export function createIncidentCorrelation(): IncidentCorrelation {
  // getRandomValues is available on browser origins where randomUUID requires a secure context.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
  return `incident-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function captureIncident(event: RendererIncident): void {
  const safe = parseRendererIncident(event);
  if (!safe || typeof window === "undefined") return;
  if (window.effortIncidents) {
    void window.effortIncidents.record(safe).catch(() => {});
    return;
  }
  browserPreview = addIncident(readBrowserIncidents(), safe, browserBuild);
  try {
    window.localStorage.setItem(INCIDENT_STORAGE_KEY, JSON.stringify(browserPreview));
    volatile = false;
  } catch { volatile = true; }
}

export async function previewIncidents(): Promise<IncidentPreview> {
  return window.effortIncidents
    ? parseIncidentPreview(await window.effortIncidents.preview(), "desktop")
    : parseIncidentPreview(readBrowserIncidents(), "browser");
}

const sourceFrames: [string, RendererFrame][] = [
  ["/src/bootstrap.ts", "renderer.bootstrap"],
  ["/src/main.tsx", "renderer.root"],
  ["/src/routes/", "renderer.route"],
  ["/components/dashboard/", "renderer.dashboard"],
  ["/components/settings/", "renderer.settings"],
  ["/components/chat/", "renderer.chat"],
  ["/lib/httpBridge.ts", "renderer.bridge"],
  ["/lib/bridge.ts", "renderer.bridge"],
];

export function rendererFrame(error: unknown, fallback: RendererFrame): RendererFrame {
  try {
    if (!(error instanceof Error) || typeof error.stack !== "string") return fallback;
    // V8 and Firefox forms. The raw frame is read only here and never placed in an incident.
    for (const line of error.stack.slice(0, 8192).split("\n").slice(0, 12)) {
      if (!/^\s*at\s/.test(line) && !line.includes("@")) continue;
      for (const [source, frame] of sourceFrames) if (line.includes(source)) return frame;
      if (/\/assets\/(?:main|bootstrap|index)-[a-z0-9_-]+\.js:\d+:\d+/i.test(line)) return "renderer.bundle";
    }
  } catch { /* Custom error getters cannot make the recorder fail. */ }
  return fallback;
}

const caught = new WeakSet<object>();

export function captureRendererFailure(code: RendererFailureCode, error: unknown, fallback: RendererFrame): void {
  if (error && typeof error === "object") {
    if (caught.has(error)) return;
    caught.add(error);
  }
  captureIncident({ code, frame: rendererFrame(error, fallback) });
}

const wired = new WeakSet<Window>();
export function installRendererIncidentCapture(target: Window): void {
  if (wired.has(target)) return;
  wired.add(target);
  target.addEventListener("error", event => {
    // Browsers report deferred ResizeObserver notifications as an error even when layout recovers next frame.
    if (event.isTrusted && !event.error && (event.message === "ResizeObserver loop completed with undelivered notifications." ||
      event.message === "ResizeObserver loop limit exceeded")) return;
    captureRendererFailure("renderer.error", event.error, "renderer.unknown");
  });
  target.addEventListener("unhandledrejection", event => captureRendererFailure("renderer.rejection", event.reason, "renderer.unknown"));
}
