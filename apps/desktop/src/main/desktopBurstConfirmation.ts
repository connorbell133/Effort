import type { IpcMain, WebContents } from "electron";
import { BURST_CONFIRMATION_CHANNEL } from "../../../../engine/node/src/shared/burstConfirmationMetrics.ts";
import { recordDesktopBurstConfirmation } from "../../../../engine/node/src/adapters/burstConfirmationMetrics.ts";
import { STATE_DIR } from "../../../../engine/node/src/adapters/effortPaths.ts";
import { trustedCredentialFrame } from "./setupBoundary.ts";

export function registerDesktopBurstConfirmation(ipc: IpcMain, appUrl: string) {
  const windows = new WeakSet<WebContents>();
  ipc.handle(BURST_CONFIRMATION_CHANNEL, (event, value: unknown) => {
    const frame = event.senderFrame;
    if (windows.has(event.sender) && trustedCredentialFrame(frame, event.sender.mainFrame, frame?.url ?? "", appUrl))
      recordDesktopBurstConfirmation(STATE_DIR, value);
  });
  return (contents: WebContents) => { windows.add(contents); };
}
