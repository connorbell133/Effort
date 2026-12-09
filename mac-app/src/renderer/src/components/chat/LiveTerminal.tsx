import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { GespenstTerminal } from "@gespenst/core";
import terminalCss from "@gespenst/core/style.css?inline";
import effortMark from "../../assets/effort-mark.svg";
import { Button } from "../ui/button";
import { resizeFocusedTerminal, terminalInput } from "./terminalInteraction";
import { terminalFrame, fittedSurface } from "./terminalFrame";
import { observeTerminalLayout } from "./terminalLayout";

const frameHtml = `<!doctype html><meta charset="utf-8"><style>${terminalCss}
html,body{color-scheme:dark;background:#1d1f21;margin:0;width:100%;height:100%;overflow:clip}</style><body></body>`;

function TerminalLoading({ connecting }: { connecting: boolean }) {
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
    <span className="sr-only">{connecting ? "Connecting to Rex…" : "Fitting terminal…"}</span>
  </div>;
}

export default function LiveTerminal({ effort, block, name, role, clicked, focusRequest }: { focusRequest: RefObject<(() => void) | null>; role: string; clicked?: number; effort: string; block: string; name: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const mountViewport = useCallback((node: HTMLDivElement | null) => {
    viewport.current = node;
    if (node) node.inert = true;
  }, []);
  const connectIntent = useRef(false);
  const surface = useRef<HTMLIFrameElement>(null);
  const [doc, setDocument] = useState<Document | null>(null);
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [entered, setEntered] = useState(false);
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
    const toggle = outer.closest("[data-chat-column]")?.querySelector<HTMLButtonElement>("[data-terminal-toggle]");
    let wantsKeyboard = clicked !== undefined || connectIntent.current;
    connectIntent.current = false;
    const onKey = (event: KeyboardEvent) => {
      if (event.shiftKey && event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        toggle?.focus();
      } else if (showing && event.key.length === 1) mark("firstPrintableKey");
    };
    doc.addEventListener("keydown", onKey, true);
    const id = crypto.randomUUID();
    let active = true;
    let presentation: ReturnType<typeof terminalFrame> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let showing = false;
    function watch() {
      clearTimeout(watchdog);
      if (!showing && !document.hidden) watchdog = setTimeout(() => fail(Error(
        "The terminal frame did not settle. Reconnect to read the current Rex screen."
      )), 15000);
    }
    document.addEventListener("visibilitychange", watch);
    watch();
    let term: GespenstTerminal | undefined;
    let layout: ReturnType<typeof observeTerminalLayout> | undefined;
    const dispose = () => {
      if (!active) return;
      active = false;
      focusRequest.current = null;
      clearTimeout(watchdog);
      document.removeEventListener("visibilitychange", watch);
      presentation?.close();
      frame.style.opacity = "0";
      delete frame.dataset.painted;
      layout?.close();
      doc.removeEventListener("keydown", onKey, true);
      outer.inert = true;
      term?.dispose();
      for (const key of ["attachedBlock", "session", "snapshotGrid", "grid", "requestedGrid", "resizeAck", "gridOwned", "gridCount", "requestCount", "ackCount", "timing"]) delete outer.dataset[key];
      void api.close(id).catch(() => {});
    };
    const fail = (reason: unknown) => {
      if (!active) return;
      if (document.activeElement === frame) toggle?.focus();
      dispose();
      setReady(false);
      setError(String(reason instanceof Error ? reason.message : reason).replace(/^Error invoking remote method '[^']+': Error: /, ""));
    };
    outer.inert = true;
    focusRequest.current = () => { wantsKeyboard = true; };
    setEntered(false);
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
      let paintedRows = 0, synchronized = false;
      instance.on("viewportChange", ({ state }) => {
        paintedRows = state.viewportLength;
        synchronized = !!state.modes?.synchronizedOutputMode;
        mark("emulatorPaint");
        presentation?.painted();
      });
      await instance.restore(bytes);
      if (!active) return;
      mark("restored");
      presentation = terminalFrame(
        () => fittedSurface(outer, frame, instance, grid),
        () => instance.writeAsync(new Uint8Array()),
        visible => {
          showing = visible;
          frame.style.opacity = visible ? "1" : "0";
          frame.toggleAttribute("data-painted", visible);
          if (visible) { outer.inert = false; setEntered(true); mark("fit"); }
          setReady(visible);
          watch();
        }, fail, () => paintedRows === grid.rows && !synchronized);
      layout = observeTerminalLayout(outer, frame, instance, grid,
        async (columns, rows, current) => {
          mark("sizeStart");
          const ack = await resizeFocusedTerminal(api, id, columns, rows, current, () => mark("resizeWrite"));
          if (ack) mark("sizeAck");
          return ack;
        }, fail, usable => presentation!.update(usable), () => {
          mark("refreshStart");
          void api.refresh(id).catch(fail);
        });
      const forward = terminalInput(() => active && outer.getAttribute("aria-busy") === "false" &&
        !!layout?.focused() && presentation!.ready(), async (text, source) => {
        const first = (source === "key" || source === "text") && !("writeStart" in timing);
        if (first) mark("writeStart");
        const receipt = await api.input(id, text, first);
        if (first && active) {
          if (receipt) timing.rexWriteMs = receipt.rexWriteMs;
          mark("writeAck");
        }
      }, message => { if (active) setNotice(message); }, () => active && !!layout?.focused());
      instance.on("input", event => {
        if (event.source === "key" || event.source === "text") mark("emulatorInput");
        return forward(event);
      });
      mark("listenerReady");
      // Acquire keyboard focus under the loading mask so its resize is part of the first fit.
      void api.size(id).then(size => {
        if (!active) return;
        mark("sizeConfirmed");
        layout!.confirm(size);
        focusRequest.current = () => {
          if (!document.hasFocus() || document.activeElement !== toggle) return;
          outer.inert = false;
          mark("interactiveViewport");
          instance.focus();
          if (document.activeElement !== frame || !instance.element.contains(doc!.activeElement)) {
            fail(Error("The terminal could not receive keyboard focus. Reconnect to try again."));
            return;
          }
          mark("iframeFocus");
          mark("emulatorFocus");
        };
        if (wantsKeyboard) focusRequest.current();
      }).catch(fail);

      while (active) {
        const p = await api.read(id);
        if (!active) return;
        if (p.kind === "grid") layout.grid(p.columns, p.rows, p.owned);
        else if (p.kind === "snapshot") {
          const bytes = new Uint8Array(p.bytes);
          const header = new DataView(bytes.buffer);
          const columns = header.getUint16(20, true), rows = header.getUint16(22, true);
          if (!columns || !rows) throw Error("Invalid refreshed terminal grid.");
          layout.snapshot(columns, rows);
          await instance.restore(bytes);
          if (!active) return;
          const size = await api.size(id);
          if (!active) return;
          mark("snapshotRefreshed");
          layout.confirm(size);
        }
        else if (p.kind === "output" && p.bytes.length) {
          const afterInput = "writeStart" in timing;
          if (afterInput) mark("outputAfterInput");
          await instance.writeAsync(new Uint8Array(p.bytes));
          if (afterInput) mark("outputDrawnAfterInput");
          if (active) layout.redrawn();
        }
      }
    }
    void attach().catch(fail);
    return dispose;
  }, [attempt, block, effort, doc, clicked, focusRequest]);
  const busy = !ready && !error;
  return <section aria-label={`${name} live terminal`} className={`absolute inset-0 isolate flex min-w-0 flex-col p-2 ${busy ? "bg-card" : "bg-background"}`}>
    {busy && <TerminalLoading connecting={!entered} />}
    <div className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border ${busy ? "bg-card" : "bg-[#1d1f21]"}`}>
      <div className="flex min-h-8 items-center justify-between gap-2 px-3 py-2 text-xs text-zinc-300">
        <span role="status">{error || notice || (busy ? "" : name)}</span>
        {error && !error.includes("Block closed.") ? <Button size="xs" onClick={() => {
          connectIntent.current = true;
          viewport.current?.closest("[data-chat-column]")?.querySelector<HTMLButtonElement>("[data-terminal-toggle]")?.focus();
          retry(n => n + 1);
        }}>Reconnect</Button>
          : ready ? <span>Shift + Tab to controls</span> : null}
      </div>
      <div ref={mountViewport} data-terminal-role={role} data-terminal-block={block} data-terminal-effort={effort} aria-busy={busy}
        className="relative min-h-0 min-w-0 flex-1 overflow-clip font-mono">
        <iframe ref={surface} srcDoc={frameHtml} onLoad={e => setDocument(e.currentTarget.contentDocument)} title={`${name} terminal`} className="absolute left-0 top-0 block size-full origin-top-left border-0 bg-[#1d1f21] pointer-events-none opacity-0 data-[painted]:pointer-events-auto data-[painted]:opacity-100" />
      </div>
    </div>
  </section>;
}
