import { app, ipcMain } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { NativeTerminal } from "@effort/ui/terminal";
import { engineRequired } from "./engineRequired.ts";
import { viaEngineMutation } from "./rexConnection.ts";
import { trustedCredentialFrame } from "./setupBoundary";
import { prepareRexTerminal } from "./rexTerminal";
import { TerminalViews } from "./terminalViews";

export function registerTerminalBridge() {
  const views = new TerminalViews();
  app.on("web-contents-created", (_event, contents) => {
    const owner = contents.id;
    const release = () => views.release(owner);
    contents.on("destroyed", release);
    contents.on("render-process-gone", release);
    contents.on("did-start-navigation", (details) => { if (details.isMainFrame && !details.isSameDocument) release(); });
  });
  const terminal = (owner: number): NativeTerminal => ({
    open: (id, target) => views.open(owner, id, target, target =>
      prepareRexTerminal(target, selection => viaEngineMutation("terminal.attach", selection, engineRequired))),
    refresh: id => views.get(owner, id).refresh(),
    read: async (id) => {
      const packet = await views.get(owner, id).read();
      return "bytes" in packet ? { ...packet, bytes: Uint8Array.from(packet.bytes) } : packet;
    },
    input: async (id, text, measure) => {
      const stream = views.get(owner, id);
      const start = measure ? performance.now() : 0;
      await stream.input(text);
      if (measure) return { rexWriteMs: performance.now() - start };
    },
    size: id => views.get(owner, id).size(),
    resize: async (id, columns, rows, revision) => {
      const actual = await views.get(owner, id).resize(columns, rows, revision);
      return actual && { columns: actual.columns, rows: actual.rows, owned: Boolean(actual.owner), revision: actual.revision, through: actual.through };
    },
    close: async (id) => views.release(owner, id),
  });
  for (const method of ["open", "refresh", "read", "input", "size", "resize", "close"] as const) {
    ipcMain.handle(`desktop:terminal:${method}`, (event, ...args) => {
      const expected = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(join(__dirname, "../renderer/index.html")).href;
      if (!trustedCredentialFrame(event.senderFrame, event.sender.mainFrame, event.senderFrame?.url ?? "", expected))
        throw Error("Terminal requires the trusted desktop window.");
      return (terminal(event.sender.id)[method] as (...args: unknown[]) => unknown)(...args);
    });
  }
}
