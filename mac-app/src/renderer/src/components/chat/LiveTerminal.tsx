import { useEffect, useRef, useState } from "react";
import type { GespenstTerminal } from "@gespenst/core";
import terminalCss from "@gespenst/core/style.css?inline";
import effortMark from "../../assets/effort-mark.svg";
import { Button } from "../ui/button";
import { resizeFocusedTerminal, terminalInput } from "./terminalInteraction";
import { observeTerminalLayout } from "./terminalLayout";

const frameHtml = `<!doctype html><meta charset="utf-8"><style>${terminalCss}
html,body{color-scheme:dark;background:#1d1f21;margin:0;width:100%;height:100%;overflow:clip}</style><body></body>`;

function TerminalLoading() {
  const fill = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const start = performance.now();
    let frame = 0;
    const advance = (now: number) => {
      const elapsed = Math.max(0, now - start);
      // About 60% at 800 ms, then a continuous glide toward 96% while Rex connects.
      fill.current!.style.transform = `scaleX(${0.04 + 0.92 * elapsed / (elapsed + 500)})`;
      frame = requestAnimationFrame(advance);
    };
    const syncMotion = () => {
      cancelAnimationFrame(frame);
      if (motion.matches) fill.current!.style.removeProperty("transform");
      else advance(performance.now());
    };
    syncMotion();
    motion.addEventListener("change", syncMotion);
    return () => { cancelAnimationFrame(frame); motion.removeEventListener("change", syncMotion); };
  }, []);
  return <div role="status" className="pointer-events-none absolute inset-0 z-10 grid place-items-center bg-card/60 text-muted-foreground backdrop-blur-2xl">
    <div aria-hidden className="flex flex-col items-center gap-3">
      <span className="size-10 bg-current" style={{ mask: `url("${effortMark}") center / contain no-repeat` }} />
      <span className="h-0.5 w-14 overflow-hidden rounded-full bg-muted-foreground/15">
        <span ref={fill} className="block size-full origin-left rounded-full bg-muted-foreground/70 [transform:scaleX(.04)] motion-reduce:[transform:scaleX(.6)]" />
      </span>
    </div>
    <span className="sr-only">Connecting to Rex…</span>
  </div>;
}

export default function LiveTerminal({ effort, block, name, role, clicked }: { role: string; clicked?: number; effort: string; block: string; name: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLIFrameElement>(null);
  const [doc, setDocument] = useState<Document | null>(null);
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [initial, setInitial] = useState(true);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!doc) return;
    const api = window.desktopBridge!.terminal!;
    const outer = viewport.current!;
    // A scaled same-origin frame lets Chromium map pointer, selection and wheel coordinates
    // into the emulator's native pixels. Ghostty alone owns terminal scrollback.
    const frame = surface.current!;
    const mount = doc.body;
    const fonts = doc.fonts;
    const start = attempt === 0 && clicked !== undefined ? clicked : performance.now();
    const timing: Record<string, number> = {};
    const mark = (key: string) => {
      if (active && !(key in timing)) {
        timing[key] = performance.now() - start;
        outer.dataset.timing = JSON.stringify(timing);
      }
    };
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
    let paintFrame = 0;
    let term: GespenstTerminal | undefined;
    let layout: ReturnType<typeof observeTerminalLayout> | undefined;
    const dispose = () => {
      if (!active) return;
      active = false;
      cancelAnimationFrame(paintFrame);
      delete frame.dataset.painted;
      layout?.close();
      doc.removeEventListener("keydown", onKey, true);
      term?.dispose();
      for (const key of ["attachedBlock", "session", "snapshotGrid", "grid", "requestedGrid", "resizeAck", "gridOwned", "gridCount", "requestCount", "ackCount", "timing"]) delete outer.dataset[key];
      void api.close(id).catch(() => {});
    };
    const fail = (reason: unknown) => {
      if (!active) return;
      dispose();
      setReady(false);
      setError(String(reason instanceof Error ? reason.message : reason).replace(/^Error invoking remote method '[^']+': Error: /, ""));
    };
    setInitial(true);
    setNotice("");
    setError("");
    setReady(false);
    async function snapshot() {
      mark("attachStart");
      const attached = await api.open(id, { effort, block, host: "local" });
      if (!active) return;
      if (attached.block !== block) throw Error("Rex attached a different block.");
      mark("attached");
      outer.dataset.attachedBlock = attached.block;
      outer.dataset.session = attached.session;
      const first = await api.read(id);
      if (!active) return;
      if (first.kind !== "snapshot") throw Error("Rex did not send an initial snapshot.");
      mark("snapshot");
      const bytes = new Uint8Array(first.bytes);
      const header = new DataView(bytes.buffer);
      const grid = { columns: header.getUint16(20, true), rows: header.getUint16(22, true) };
      if (!grid.columns || !grid.rows) throw Error("Invalid snapshot grid.");
      outer.dataset.snapshotGrid = grid.columns + "x" + grid.rows;
      return { grid, bytes };
    }
    async function attach() {
      mark("importStart");
      const family = getComputedStyle(outer).fontFamily || "ui-monospace, monospace";
      const [emulator, first] = await Promise.all([
        import("./terminalEmulator").then(module => { mark("importReady"); return module; }),
        snapshot(),
        fonts?.load("13px " + family).then(() => fonts.ready).then(() => mark("fontsReady")),
      ]);
      if (!active || !first) return;
      const { grid, bytes } = first;
      const { createTerminal, wasm, callbacksWasm } = emulator;
      const instance = await createTerminal({ container: mount, documentOverride: mount.ownerDocument, wasm, callbacksWasm, worker: false,
        get cols() { return grid.columns; }, get rows() { return grid.rows; },
        ariaLabel: "Terminal input", accessibility: "full", fontSizePx: 13,
        fontFamily: family, });
      if (!active) { instance.dispose(); return; }
      mark("metricsReady");
      term = instance;
      await instance.restore(bytes);
      if (!active) return;
      mark("restored");
      // restore() queues a draw. Await the emulator's render completion before enabling its input.
      await instance.writeAsync(new Uint8Array());
      if (!active) return;
      mark("emulatorPaint");
      frame.dataset.painted = "";
      layout = observeTerminalLayout(outer, frame, instance, grid,
        async (columns, rows, current) => {
          mark("sizeStart");
          const ack = await resizeFocusedTerminal(api, id, columns, rows, current, () => mark("resizeWrite"));
          if (ack) mark("sizeAck");
          return ack;
        }, fail, usable => {
          setReady(usable);
          if (usable && !("fit" in timing)) {
            setInitial(false);
            mark("fit");
            paintFrame = requestAnimationFrame(() => {
              mark("beforePaint");
              paintFrame = requestAnimationFrame(() => mark("afterPaintOpportunity"));
            });
          }
        });
      instance.on("input", terminalInput(layout.focused, text => api.input(id, text), message => {
        if (active) setNotice(message);
      }));

      while (active) {
        const p = await api.read(id);
        if (!active) return;
        if (p.kind === "grid") layout.grid(p.columns, p.rows, p.owned);
        else if (p.kind === "output") await instance.writeAsync(new Uint8Array(p.bytes));
      }
    }
    void attach().catch(fail);
    return dispose;
  }, [attempt, block, effort, doc, clicked]);
  const busy = initial && !error;
  return <section aria-label={`${name} live terminal`} className={`absolute inset-0 isolate flex min-w-0 flex-col p-2 ${busy ? "bg-card" : "bg-background"}`}>
    {busy && <TerminalLoading />}
    <div className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border ${busy ? "bg-card" : "bg-[#1d1f21]"}`}>
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-zinc-300">
        <span role="status">{error || notice || (busy ? "" : name)}</span>
        {error && !error.includes("Block closed.") ? <Button size="xs" onClick={() => retry(n => n + 1)}>Reconnect</Button>
          : ready ? <span>Shift + Tab to controls</span> : null}
      </div>
      <div ref={viewport} data-terminal-role={role} data-terminal-block={block} data-terminal-effort={effort} aria-busy={busy} inert={!ready}
        className="relative min-h-0 min-w-0 flex-1 overflow-clip font-mono">
        <iframe ref={surface} srcDoc={frameHtml} onLoad={e => setDocument(e.currentTarget.contentDocument)} title={`${name} terminal`} className="invisible absolute left-0 top-0 block size-full origin-top-left border-0 bg-[#1d1f21] data-[painted]:visible" />
      </div>
    </div>
  </section>;
}
