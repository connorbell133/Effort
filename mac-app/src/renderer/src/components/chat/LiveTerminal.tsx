import { useEffect, useRef, useState } from "react";
import { createTerminal, type GespenstTerminal } from "@gespenst/core";
import "@gespenst/core/style.css";
import wasmUrl from "@gespenst/core/ghostty-vt.wasm?url&inline";
import callbacksUrl from "@gespenst/core/ghostty-callbacks.wasm?url&inline";
import { Button } from "../ui/button";
import { focusedFit, terminalInput } from "./terminalInteraction";

// Decode the bundled assets locally so packaged file: pages need neither fetch nor Node.
function wasmBytes(url: string) {
  return Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), c => c.charCodeAt(0));
}
const wasm = wasmBytes(wasmUrl);
const callbacksWasm = wasmBytes(callbacksUrl);

export default function LiveTerminal({ effort, block, name }: { effort: string; block: string; name: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const api = window.desktopBridge!.terminal!;
    const outer = viewport.current!;
    const mount = document.createElement("div");
    mount.className = "h-full w-full";
    outer.append(mount);
    const id = crypto.randomUUID();
    let active = true;
    let term: GespenstTerminal | undefined;
    let observer: ResizeObserver | undefined;
    const dispose = () => {
      if (!active) return;
      active = false;
      observer?.disconnect();
      term?.dispose();
      mount.remove();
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
      await api.open(id, { effort, block, host: "local" });
      if (!active) return;
      const first = await api.read(id);
      if (!active) return;
      if (first.kind !== "snapshot") throw Error("Rex did not send an initial snapshot.");
      const bytes = new Uint8Array(first.bytes);
      const header = new DataView(bytes.buffer);
      const cols = header.getUint16(20, true), rows = header.getUint16(22, true);
      const instance = await createTerminal({ container: mount, wasm, callbacksWasm, worker: false,
        ariaLabel: `${name} terminal`, accessibility: "full", fontSizePx: 13 });
      if (!active) { instance.dispose(); return; }
      term = instance;
      const grid = (columns: number, rows: number) => {
        const { cellWidthPx, cellHeightPx } = instance.geometry;
        mount.style.width = `${Math.ceil(columns * cellWidthPx / devicePixelRatio)}px`;
        mount.style.height = `${Math.ceil(rows * cellHeightPx / devicePixelRatio)}px`;
        instance.resize(columns, rows);
      };
      grid(cols, rows);
      await instance.restore(bytes);
      if (!active) return;
      const focused = () => active && document.hasFocus() && mount.contains(document.activeElement);
      instance.on("input", terminalInput(focused, text => api.input(id, text), message => {
        if (active) setNotice(message);
      }));
      const fit = focusedFit(focused, async () => {
        const { cellWidthPx, cellHeightPx } = instance.geometry;
        const columns = Math.max(1, Math.floor(outer.clientWidth * devicePixelRatio / cellWidthPx));
        const rows = Math.max(1, Math.floor(outer.clientHeight * devicePixelRatio / cellHeightPx));
        const actual = await api.resize(id, columns, rows);
        if (active) grid(actual.columns, actual.rows);
      });
      const fitFocused = () => { void fit().catch(fail); };
      mount.addEventListener("focusin", fitFocused);
      observer = new ResizeObserver(fitFocused);
      observer.observe(outer);
      setReady(true);
      while (active) {
        const p = await api.read(id);
        if (!active) return;
        if (p.kind === "grid") grid(p.columns, p.rows);
        else if (p.kind === "output") await instance.writeAsync(new Uint8Array(p.bytes));
      }
    }
    void attach().catch(fail);
    return dispose;
  }, [attempt, block, effort, name]);
  return <section aria-label={`${name} live terminal`} className="absolute inset-0 flex min-w-0 flex-col bg-background p-2">
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-[#1d1f21]">
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-zinc-300">
        <span role="status">{error || notice || (ready ? name : "Connecting to Rex…")}</span>
        {error && !error.includes("Block closed.") ? <Button size="xs" onClick={() => retry(n => n + 1)}>Reconnect</Button>
          : ready ? <span>Shift + Tab to controls</span> : null}
      </div>
      <div ref={viewport} inert={!ready} className="min-h-0 flex-1 overflow-auto" onKeyDownCapture={e => {
        if (e.shiftKey && e.key === "Tab") {
          e.preventDefault(); e.stopPropagation();
          document.querySelector<HTMLButtonElement>("[data-terminal-toggle]")?.focus();
        }
      }} />
    </div>
  </section>;
}
