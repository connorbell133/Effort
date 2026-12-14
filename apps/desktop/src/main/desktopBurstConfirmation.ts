import type { IpcMain, WebContents } from "electron";
import { BURST_CONFIRMATION_CHANNEL, burstConfirmationMetric } from "@effort/ui/burst-confirmation";
import type { desktopDiagnostics } from "./desktopDiagnostics.ts";
import { trustedCredentialFrame } from "./setupBoundary.ts";

export function registerDesktopBurstConfirmation(ipc: IpcMain, appUrl: string, diagnostics: ReturnType<typeof desktopDiagnostics>) {
  const windows = new WeakSet<WebContents>();
  ipc.handle(BURST_CONFIRMATION_CHANNEL, (event, value: unknown) => {
    const frame = event.senderFrame;
    if (!windows.has(event.sender) || !trustedCredentialFrame(frame, event.sender.mainFrame, frame?.url ?? "", appUrl)) return;
    const metric = burstConfirmationMetric(value);
    if (metric?.source === "desktop") return diagnostics.request("burst.confirmation", metric).then(() => {}, () => {});
  });
  return (contents: WebContents) => { windows.add(contents); };
}
