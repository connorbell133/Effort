// Opt-in EFT-357 harness. Reuse the shipped owner client, Rex transport, and Ghostty build.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { sdkRelay } from "../../../apps/desktop/src/main/sdkRelay.ts";
import { prepareRexTerminal } from "../../../apps/desktop/src/main/rexTerminal.ts";

const dependency = createRequire(new URL("../../../packages/ui/package.json", import.meta.url));
const packageUrl = pathToFileURL(dependency.resolve("@gespenst/core/package.json"));
const core = await import(new URL("dist/core.js", packageUrl));
const wasm = name => readFile(dependency.resolve(`@gespenst/core/${name}.wasm`));

function composite(color, background) {
  const alpha = color.a ?? 1;
  if (alpha === 1) return color;
  return {
    r: Math.round(color.r * alpha + background.r * (1 - alpha)),
    g: Math.round(color.g * alpha + background.g * (1 - alpha)),
    b: Math.round(color.b * alpha + background.b * (1 - alpha)),
  };
}

function luminance({ r, g, b }) {
  const linear = value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function frame(terminal, focused = false) {
  const { cols, rows, viewportRows, colors, cursor } = terminal.viewport();
  const rgb = color => (color.r << 16) | (color.g << 8) | color.b;
  // Gespenst's background layer draws the selection over the terminal background.
  // Rune receives opaque RGB runs, so resolve the overlay before serializing it.
  const themeHighlight = focused ? colors.selectionBackground : colors.selectionInactiveBackground;
  const highlight = themeHighlight ?? colors.selectionBackground ?? colors.foreground;
  const selectedBackground = composite(highlight, colors.background);
  const selectedBg = rgb(selectedBackground);
  const selectedLuminance = luminance(selectedBackground) + 0.05;
  // Keep the theme's text color when legible, using Gespenst's black/white contrast targets as a fallback.
  const contrastFallback = selectedLuminance / 0.05 >= 1.05 / selectedLuminance ? 0x000000 : 0xffffff;
  return {
    kind: "frame", cols, rows,
    background: rgb(colors.background),
    cursor: cursor.visible && cursor.x != null && cursor.y != null
      ? [cursor.x, cursor.y, rgb(colors.cursor ?? colors.foreground)] : null,
    offset: terminal.bufferState().viewportY,
    lines: viewportRows.map(line => {
      const runs = [];
      for (const cell of line.cells) {
        if (cell.width === "spacer-tail" || cell.width === "spacer-head") continue;
        const width = cell.width === "wide" ? 2 : 1;
        let foreground = cell.foreground ?? colors.foreground;
        let background = cell.background ?? colors.background;
        if (cell.style.inverse) [foreground, background] = [background, foreground];
        let fg = rgb(foreground);
        let bg = rgb(background);
        if (line.selection && line.selection.start <= cell.x && cell.x < line.selection.end) {
          const selectedForeground = composite(colors.selectionForeground ?? foreground, selectedBackground);
          const textLuminance = luminance(selectedForeground) + 0.05;
          const contrast = Math.max(textLuminance, selectedLuminance) / Math.min(textLuminance, selectedLuminance);
          fg = contrast >= 4.5 ? rgb(selectedForeground) : contrastFallback;
          bg = selectedBg;
        }
        const text = cell.style.invisible ? " " : cell.text || " ";
        const run = runs.at(-1);
        // Keep non-ASCII graphemes positioned by Ghostty. A fallback font may have different advances.
        const ascii = /^[ -~]$/.test(text);
        if (ascii && run?.ascii && run.x + run.width === cell.x && run.fg === fg && run.bg === bg && run.bold === cell.style.bold) {
          run.text += text;
          run.width += width;
        } else runs.push({ x: cell.x, width, text, fg, bg, bold: cell.style.bold, ascii });
      }
      return { y: line.y, text: line.text, runs };
    }),
  };
}

export async function ghostty() {
  return core.createCoreRuntime({ wasm: await wasm("ghostty-vt"), callbacksWasm: await wasm("ghostty-callbacks") });
}

export function restore(terminal, snapshot) {
  const { cellWidthPx, cellHeightPx } = terminal.geometry;
  terminal.restore(snapshot);
  const { cols, rows } = terminal.geometry;
  // Rex snapshots can omit pixel metrics. Selection gestures require nonzero surface geometry.
  terminal.resize(cols, rows, cellWidthPx, cellHeightPx);
}

async function bridge() {
  const [host, effort, session, block] = process.argv.slice(2);
  if (host !== "local" || !effort || !/^session:[\w-]{1,64}$/.test(session) || !/^block:[\w-]{1,64}$/.test(block))
    throw Error("The prototype requires an exact local effort, session and block.");
  const executable = process.env.REX_EFFORT_ENGINE_EXECUTABLE;
  if (!executable || !process.env.REX_EFFORT_HOME || !process.env.REX_EFFORT_STATE)
    throw Error("Set the executable, config and state paths for the disposable Effort owner.");

  const start = performance.now();
  const emit = value => process.stdout.write(JSON.stringify(value) + "\n");
  const mark = (event, extra = {}) => console.error(JSON.stringify({ event, ms: performance.now() - start, ...extra }));
  const runtime = await ghostty();
  const client = sdkRelay.connect({
    start: () => spawn(executable, ["serve", "--connect"], { stdio: ["pipe", "pipe", "inherit"] }),
  });
  let stream, terminal, timer, closed = false, dirty = false, focused = false, owned = false, pending = 0;
  let expectedPackets = 0, receivedPackets = 0, desiredGrid, firstInput;
  const commands = createInterface({ input: process.stdin });
  const stop = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    stream?.close();
    client.stop();
    commands.close();
    process.stdin.destroy();
    runtime.dispose();
  };
  commands.once("close", stop);
  if (process.stdin.destroyed) { stop(); return; }
  const repaint = () => {
    dirty = true;
    if (timer || closed || !terminal) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (closed || !dirty) return;
      if (process.stdout.writableNeedDrain) { process.stdout.once("drain", repaint); return; }
      dirty = false;
      emit(frame(terminal, focused));
    }, 24);
  };
  const fail = error => {
    if (closed) return;
    emit({ kind: "error", message: error.message });
    stop();
  };
  try {
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(Error("Effort owner did not negotiate the connection.")), 6000);
      client.subscribe({ onConnectionState(state) {
        if (state === "ready") { clearTimeout(deadline); resolve(); }
      } });
      client.start();
    });
    if (closed) return;
    const factory = await prepareRexTerminal({ host, effort, block }, async target => {
      const result = await client.requestEngine("terminal.attach", { ...target, session });
      if (result.session !== session) throw Error("The owner returned a different Rex session.");
      return result;
    });
    if (closed) return;
    stream = factory();
    mark("attached", stream.identity);
    const first = await stream.read();
    if (first.kind !== "snapshot") throw Error("Expected a Rex snapshot.");
    receivedPackets++;
    terminal = runtime.createTerminal();
    restore(terminal, first.bytes);
    const size = await stream.size(false);
    if (closed) return;
    expectedPackets = size.through;
    owned = size.owned;
    mark("snapshot", { columns: terminal.geometry.cols, rows: terminal.geometry.rows, owned });
    emit({ kind: "ready", ...stream.identity, owned });
    repaint();

    const resize = async () => {
      if (!focused || owned || receivedPackets < expectedPackets || !desiredGrid || pending) return;
      const request = desiredGrid;
      desiredGrid = undefined;
      pending++;
      try {
        const current = await stream.size();
        if (closed) return;
        owned = current.owned;
        if (!focused || owned || desiredGrid || current.through > receivedPackets) {
          if (focused && !desiredGrid && !owned) desiredGrid = request;
          expectedPackets = Math.max(expectedPackets, current.through);
          return;
        }
        if (current.columns === request.cols && current.rows === request.rows) return;
        const ack = await stream.resize(request.cols, request.rows, current.revision);
        if (ack && !closed) {
          expectedPackets = Math.max(expectedPackets, ack.through);
          owned = Boolean(ack.owner);
          mark("resize", { columns: ack.columns, rows: ack.rows, owned });
        }
      } finally { pending--; }
    };
    const fit = () => void resize().then(() => {
      if (!closed && focused && !owned && !pending && desiredGrid && expectedPackets <= receivedPackets) fit();
    }, fail);
    let writing = false;
    const inputs = [];
    const write = async () => {
      if (writing) return;
      writing = true;
      try {
        while (!closed && focused && receivedPackets >= expectedPackets && inputs.length) {
          const { type, data } = inputs.shift();
          const bytes = type === "paste" ? terminal.paste(data) : type === "text" ? terminal.text(data) : terminal.key(data);
          if (!bytes.length) continue;
          const began = performance.now();
          firstInput ??= began;
          await stream.input(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
          mark("input-ack", { writeMs: performance.now() - began, input: type });
        }
      } catch (error) { fail(error); }
      finally { inputs.length = 0; writing = false; }
    };
    commands.on("line", line => {
      if (closed) return;
      try {
        const command = JSON.parse(line);
        switch (command.type) {
          case "focus": {
            const changed = focused !== command.focused;
            focused = command.focused;
            if (!focused) { desiredGrid = undefined; inputs.length = 0; }
            if (changed) repaint();
            break;
          }
          case "resize": desiredGrid = command; fit(); break;
          case "key": case "text": case "paste":
            if (!focused || receivedPackets < expectedPackets) return;
            if (inputs.length === 32) throw Error("Terminal input queue is full.");
            inputs.push(command);
            void write();
            break;
          case "scroll": terminal.scrollLines(command.lines); repaint(); break;
          case "pointer": {
            const geometry = terminal.geometry;
            terminal.pointer({ ...command.data, button: "left", forceSelection: true,
              x: command.data.x * geometry.cellWidthPx, y: command.data.y * geometry.cellHeightPx });
            repaint();
            break;
          }
          case "copy": emit({ kind: "copy", text: terminal.getSelection({ format: "plain", unwrap: true, trim: true }) }); break;
        }
      } catch (error) { fail(error); }
    });

    while (!closed) {
      const packet = await stream.read();
      if (closed) return;
      receivedPackets++;
      switch (packet.kind) {
        case "grid":
          owned = packet.owned;
          terminal.resize(packet.columns, packet.rows);
          break;
        case "output":
          terminal.write(packet.bytes);
          if (firstInput !== undefined) {
            mark("output-after-input", { outputMs: performance.now() - firstInput });
            firstInput = undefined;
          }
          break;
        default: throw Error("The prototype requires a fresh open for a second snapshot.");
      }
      repaint();
      fit();
    }
  } catch (error) { fail(error); }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  bridge().catch(error => {
    process.stdout.write(JSON.stringify({ kind: "error", message: error.message }) + "\n");
    process.exitCode = 1;
  });
}
