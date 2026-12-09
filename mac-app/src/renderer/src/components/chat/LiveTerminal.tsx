import { useEffect, useRef, useState } from "react";
import { createTerminal, type GespenstTerminal } from "@gespenst/core";
import terminalCss from "@gespenst/core/style.css?inline";
import wasmUrl from "@gespenst/core/ghostty-vt.wasm?url&inline";
import callbacksUrl from "@gespenst/core/ghostty-callbacks.wasm?url&inline";
import { Button } from "../ui/button";
import { terminalInput } from "./terminalInteraction";
import { observeTerminalLayout } from "./terminalLayout";

// Decode the bundled assets locally so packaged file: pages need neither fetch nor Node.
function wasmBytes(url: string) {
  return Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), c => c.charCodeAt(0));
}
const wasm = wasmBytes(wasmUrl);
const callbacksWasm = wasmBytes(callbacksUrl);

const frameHtml = `<!doctype html><meta charset="utf-8"><style>${terminalCss}
html,body{margin:0;width:100%;height:100%;overflow:clip}</style><body></body>`;

export default function LiveTerminal({ effort, block, name }: { effort: string; block: string; name: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLIFrameElement>(null);
  const [doc, setDocument] = useState<Document | null>(null);
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!doc) return;
    const api = window.desktopBridge!.terminal!;
    const outer = viewport.current!;
    // A scaled same-origin frame lets Chromium map pointer, selection and wheel coordinates
    // into the emulator's native pixels. Ghostty alone owns terminal scrollback.
    const frame = surface.current!;
    const mount = doc.body;
    const onKey = (event: KeyboardEvent) => {
      if (event.shiftKey && event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        outer.closest("[data-chat-column]")?.querySelector<HTMLButtonElement>("[data-terminal-toggle]")?.focus();
      }
    };
    doc.addEventListener("keydown", onKey, true);
    const id = crypto.randomUUID();
    let active = true;
    let term: GespenstTerminal | undefined;
    let layout: ReturnType<typeof observeTerminalLayout> | undefined;
    const dispose = () => {
      if (!active) return;
      active = false;
      layout?.close();
      doc.removeEventListener("keydown", onKey, true);
      term?.dispose();
      for (const key of ["attachedBlock", "session", "snapshotGrid", "grid", "requestedGrid", "resizeAck", "gridOwned"]) delete outer.dataset[key];
      void api.close(id).catch(() => {});
    };
    const fail = (reason: unknown) => {
      if (!active) return;
      dispose();
      setReady(false);
      setError(String(reason instanceof Error ? reason.message : reason).replace(/^Error invoking remote method '[^']+': Error: /, ""));
    };
    setNotice("");
    setError("");
    setReady(false);
    async function attach() {
      const attached = await api.open(id, { effort, block, host: "local" });
      if (!active) return;
      if (attached.block !== block) throw Error("Rex attached a different block.");
      outer.dataset.attachedBlock = attached.block;
      outer.dataset.session = attached.session;
      const first = await api.read(id);
      if (!active) return;
      if (first.kind !== "snapshot") throw Error("Rex did not send an initial snapshot.");
      const bytes = new Uint8Array(first.bytes);
      const header = new DataView(bytes.buffer);
      const grid = { columns: header.getUint16(20, true), rows: header.getUint16(22, true) };
      if (!grid.columns || !grid.rows) throw Error("Invalid snapshot grid.");
      outer.dataset.snapshotGrid = grid.columns + "x" + grid.rows;
      const instance = await createTerminal({ container: mount, documentOverride: mount.ownerDocument, wasm, callbacksWasm, worker: false,
        get cols() { return grid.columns; }, get rows() { return grid.rows; },
        ariaLabel: "Terminal input", accessibility: "full", fontSizePx: 13,
        fontFamily: getComputedStyle(outer).fontFamily || "ui-monospace, monospace", });
      if (!active) { instance.dispose(); return; }
      term = instance;
      await instance.restore(bytes);
      if (!active) return;
      layout = observeTerminalLayout(outer, frame, instance, grid,
        (columns, rows) => api.resize(id, columns, rows), fail);
      instance.on("input", terminalInput(layout.focused, text => api.input(id, text), message => {
        if (active) setNotice(message);
      }));
      setReady(true);
      while (active) {
        const p = await api.read(id);
        if (!active) return;
        if (p.kind === "grid") layout.grid(p.columns, p.rows, p.owned);
        else if (p.kind === "output") await instance.writeAsync(new Uint8Array(p.bytes));
      }
    }
    void attach().catch(fail);
    return dispose;
  }, [attempt, block, effort, doc]);
  return <section aria-label={`${name} live terminal`} className="absolute inset-0 flex min-w-0 flex-col bg-background p-2">
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-[#1d1f21]">
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-zinc-300">
        <span role="status">{error || notice || (ready ? name : "Connecting to Rex…")}</span>
        {error && !error.includes("Block closed.") ? <Button size="xs" onClick={() => retry(n => n + 1)}>Reconnect</Button>
          : ready ? <span>Shift + Tab to controls</span> : null}
      </div>
      <div ref={viewport} data-terminal-block={block} data-terminal-effort={effort} inert={!ready}
        className="relative min-h-0 min-w-0 flex-1 overflow-clip font-mono">
        <iframe ref={surface} srcDoc={frameHtml} onLoad={e => setDocument(e.currentTarget.contentDocument)} title={`${name} terminal`} className="absolute left-0 top-0 block origin-top-left border-0" />
      </div>
    </div>
  </section>;
}
