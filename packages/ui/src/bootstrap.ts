import { configureBridge } from "./lib/bridge";
import type { Bridge } from "./shared/effort";
export type { Bridge, Change, Patch } from "./shared/effort";
import { captureRendererFailure, installRendererIncidentCapture, previewIncidents } from "./lib/incidents";

export function startRenderer(source: Bridge | Promise<Bridge | null>, version: string) {
  configureBridge(source, version);
  installRendererIncidentCapture(window);
  void import("./main").catch(error => {
    captureRendererFailure("renderer.bootstrap", error, "renderer.bootstrap");
    const root = document.getElementById("root") ?? document.body;
    if (!root) return;
    const title = document.createElement("h1");
    title.textContent = "Effort could not start";
    const reload = document.createElement("button");
    reload.textContent = "Reload Effort";
    reload.onclick = () => location.reload();
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "View local incident history";
    const preview = document.createElement("pre");
    details.append(summary, preview);
    details.ontoggle = () => {
      if (details.open) void previewIncidents().then(
        history => { preview.textContent = JSON.stringify(history, null, 2); },
        () => { preview.textContent = "Incident history is unavailable."; },
      );
    };
    root.replaceChildren(title, reload, details);
  });
}
