// The Rune terminal helper (EFT-357, EFT-377). Reuses the shipped owner client, Rex transport and Ghostty build.
// From a checkout Node runs this file. The preview carries it bundled (bundle.mjs) with Ghostty's wasm beside it,
// run by the installed Effort app's runtime.
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sdkRelay } from "../../../apps/desktop/src/main/sdkRelay.ts";
import { prepareRexTerminal } from "../../../apps/desktop/src/main/rexTerminal.ts";

async function ghosttyCore() {
  const beside = new URL("ghostty-vt.wasm", import.meta.url);
  if (existsSync(beside)) {
    const core = await import("@gespenst/core/headless");
    return { core, wasm: name => readFile(new URL(`${name}.wasm`, import.meta.url)) };
  }
  const dependency = createRequire(new URL("../../../packages/ui/package.json", import.meta.url));
  const packageUrl = pathToFileURL(dependency.resolve("@gespenst/core/package.json"));
  const core = await import(new URL("dist/core.js", packageUrl));
  return { core, wasm: name => readFile(dependency.resolve(`@gespenst/core/${name}.wasm`)) };
}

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
  const { core, wasm } = await ghosttyCore();
  return core.createCoreRuntime({ wasm: await wasm("ghostty-vt"), callbacksWasm: await wasm("ghostty-callbacks") });
}

export function restore(terminal, snapshot) {
  const { cellWidthPx, cellHeightPx } = terminal.geometry;
  terminal.restore(snapshot);
  const { cols, rows } = terminal.geometry;
  // Rex snapshots can omit pixel metrics. Selection gestures require nonzero surface geometry.
  terminal.resize(cols, rows, cellWidthPx, cellHeightPx);
}

const inputLimit = 32;
const resync = "Open Terminal again to load a fresh Rex snapshot.";

function scheduleFrame(paint) {
  const timer = setTimeout(paint, 24);
  return () => clearTimeout(timer);
}

// One helper owns one token, verified target, transport, emulator and write queue.
export function runAttachment({ binding, runtime, signal, authorize, emit, mark, retire, schedule = scheduleFrame }) {
  const send = event => emit({ ...event, token: binding.token });
  const inputs = [];
  let stream, terminal, cancelFrame, desiredGrid, firstInput;
  let closed = false, ready = false, frameSent = false, scheduled = false;
  let focused = false, owned = false, resizing = false, writing = false;
  let expectedPackets = 0, receivedPackets = 0, inputQueueHighWater = 0, inputBytes = 0;
  let outputQueueHighWater = 0, outputPeak = 0, outputPeakBytes = 0;
  let dispatched = 0, acknowledged = 0, focusRevision = 0;
  const caughtUp = () => receivedPackets >= expectedPackets;
  const discardInput = () => { inputs.length = 0; inputBytes = 0; };
  const stop = (reason = "closed") => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", onAbort);
    cancelFrame?.();
    discardInput();
    stream?.close();
    mark("closed", { reason, inputQueueHighWater, dispatched, acknowledged, receivedPackets });
    retire?.();
  };
  const onAbort = () => stop();
  signal.addEventListener("abort", onAbort, { once: true });
  const fail = (code, explanation) => {
    if (closed) return;
    send({ kind: "error", code, message: `${explanation} ${resync}` });
    stop(code);
  };
  const lostStream = (error, input = false) => {
    if (/display buffer|size limit/.test(error.message)) fail("overflow", "Terminal output exceeded its buffer.");
    else if (input || dispatched !== acknowledged) fail("input-uncertain", "Rex did not confirm terminal input.");
    else fail("disconnected", "Lost the verified Rex terminal.");
  };
  const repaint = () => {
    if (!ready || !caughtUp() || scheduled || closed) return;
    scheduled = true;
    cancelFrame = schedule(() => {
      scheduled = false;
      if (closed || !caughtUp()) return;
      frameSent = true;
      send(frame(terminal, focused));
    });
  };
  const publish = () => {
    if (!caughtUp()) return;
    if (!ready) {
      ready = true;
      mark("snapshot", { columns: terminal.geometry.cols, rows: terminal.geometry.rows, owned, through: receivedPackets });
      send({ kind: "ready", ...binding, owned });
    }
    repaint();
  };

  const resize = async () => {
    if (!focused || owned || !caughtUp() || !desiredGrid || resizing) return;
    const request = desiredGrid;
    desiredGrid = undefined;
    resizing = true;
    const focusAtRequest = focusRevision;
    try {
      const current = await stream.size();
      if (closed) return;
      if (current.through >= receivedPackets) owned = current.owned;
      expectedPackets = Math.max(expectedPackets, current.through);
      if (!focused || focusRevision !== focusAtRequest) return;
      if (owned || desiredGrid || !caughtUp()) {
        if (!desiredGrid && !owned) desiredGrid = request;
        return;
      }
      if (current.columns === request.cols && current.rows === request.rows) return;
      const ack = await stream.resize(request.cols, request.rows, current.revision);
      if (ack && !closed) {
        expectedPackets = Math.max(expectedPackets, ack.through);
        if (ack.through >= receivedPackets) owned = Boolean(ack.owner);
        mark("resize", { columns: ack.columns, rows: ack.rows, owned: Boolean(ack.owner), revision: ack.revision,
          requestRevision: current.revision, through: ack.through });
      }
    } finally { resizing = false; }
  };
  const fit = () => void resize().then(() => {
    if (!closed && focused && !owned && !resizing && desiredGrid && caughtUp()) fit();
  }, lostStream);
  const write = async () => {
    if (writing) return;
    writing = true;
    try {
      while (!closed && focused && caughtUp() && inputs.length) {
        const { type, data, bytes: size } = inputs.shift();
        inputBytes -= size;
        const bytes = type === "paste" ? terminal.paste(data) : type === "text" ? terminal.text(data) : terminal.key(data);
        if (!bytes.length) continue;
        const began = performance.now();
        firstInput ??= began;
        dispatched++;
        mark("input-dispatch", { input: type, sequence: dispatched });
        await stream.input(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        if (closed) return;
        acknowledged++;
        mark("input-ack", { writeMs: performance.now() - began, input: type, sequence: acknowledged });
      }
    } catch (error) {
      lostStream(error, true);
    } finally {
      // Input queued against old screen state is discarded if the grid fence advances.
      discardInput();
      writing = false;
    }
  };

  function command(command) {
    if (closed || command?.token !== binding.token) return;
    if (command.type === "close") { stop(); return; }
    if (!frameSent) return;
    try {
      switch (command.type) {
        case "focus": {
          const changed = focused !== command.focused;
          focused = command.focused;
          if (!focused) { desiredGrid = undefined; discardInput(); }
          if (changed) { focusRevision++; repaint(); }
          break;
        }
        case "resize": desiredGrid = command; fit(); break;
        case "key": case "text": case "paste": {
          if (!focused || !caughtUp()) return;
          const bytes = command.type === "key" ? 16 : Buffer.byteLength(command.data);
          if (inputs.length >= inputLimit || inputBytes + bytes > 1 << 20) {
            fail("overflow", "Terminal input exceeded its buffer.");
            return;
          }
          inputs.push({ ...command, bytes });
          inputBytes += bytes;
          if (inputs.length > inputQueueHighWater) {
            inputQueueHighWater = inputs.length;
            if ((inputQueueHighWater & (inputQueueHighWater - 1)) === 0)
              mark("input-queue", { inputQueueHighWater, capacity: inputLimit });
          }
          void write();
          break;
        }
        case "scroll": terminal.scrollLines(command.lines); repaint(); break;
        case "pointer": {
          const geometry = terminal.geometry;
          terminal.pointer({ ...command.data, button: "left", forceSelection: true,
            x: command.data.x * geometry.cellWidthPx, y: command.data.y * geometry.cellHeightPx });
          repaint();
          break;
        }
        case "copy": send({ kind: "copy", text: terminal.getSelection({ format: "plain", unwrap: true, trim: true }) }); break;
      }
    } catch { fail("invalid-command", "The terminal could not process a command."); }
  }

  const done = (async () => {
    if (signal.aborted) stop();
    if (closed) return;
    try {
      const factory = await authorize();
      if (closed) return;
      stream = factory();
      if (stream.identity.session !== binding.session || stream.identity.block !== binding.block)
        throw Error("Mismatched Rex stream.");
      mark("attached");
      const first = await stream.read();
      if (closed) return;
      if (first.kind !== "snapshot") throw Error("Expected a Rex snapshot.");
      receivedPackets++;
      terminal = runtime.createTerminal();
      restore(terminal, first.bytes);
      const size = await stream.size(false);
      if (closed) return;
      expectedPackets = size.through;
      owned = size.owned;
      publish();

      while (!closed) {
        // Proof metric: ordered packets waiting in the shipping transport's bounded backlog, one mark per drained peak.
        const backlog = stream.packets?.length ?? 0;
        if (backlog > outputPeak) [outputPeak, outputPeakBytes] = [backlog, stream.buffered];
        if (!backlog && outputPeak) {
          outputQueueHighWater = Math.max(outputQueueHighWater, outputPeak);
          mark("output-queue", { peak: outputPeak, peakBytes: outputPeakBytes, outputQueueHighWater, capacity: 4096 });
          outputPeak = 0;
        }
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
          default: throw Error("Expected a fresh open for a second snapshot.");
        }
        publish();
        fit();
      }
    } catch (error) { lostStream(error); }
  })();
  return { command, done };
}

// The owner to reach: Rune's own engine relay argv (RUNE_TERMINAL_OWNER, JSON), else a disposable stage's owner.
export function ownerArgv(env) {
  if (env.RUNE_TERMINAL_OWNER) {
    const argv = JSON.parse(env.RUNE_TERMINAL_OWNER);
    if (!Array.isArray(argv) || !argv.length || !argv.every(arg => typeof arg === "string"))
      throw Error("The terminal owner is not an argv.");
    return argv;
  }
  const executable = env.REX_EFFORT_ENGINE_EXECUTABLE;
  if (!executable || !env.REX_EFFORT_HOME || !env.REX_EFFORT_STATE)
    throw Error("Set the executable, config and state paths for the disposable Effort owner.");
  return [executable, "serve", "--connect"];
}

// An empty session lets the owner resolve the effort's own Rex session, as the desktop asks; it is then pinned.
export function exactTarget([host, effort, session, block, token]) {
  if (host !== "local" || !effort || session && !/^session:[\w-]{1,64}$/.test(session) || !/^block:[\w-]{1,64}$/.test(block))
    throw Error("The terminal requires an exact local effort, session and block.");
  if (!token || !/^[a-zA-Z0-9-]{1,80}$/.test(token)) throw Error("Missing terminal attachment token.");
  return { host, effort, session, block, token };
}

// Asks the owner for exactly this target. The first answer pins an unnamed Rex session for the attachment's
// life: a reconnect or a reply naming another session is refused, never followed.
export function attachExactly(binding, request) {
  return prepareRexTerminal(binding, target => request({
    ...target, ...(binding.session && { session: binding.session }),
  }).then(result => {
    if (binding.session && result.session !== binding.session) throw Error("The owner returned a different Rex session.");
    binding.session = result.session;
    return result;
  }));
}

async function bridge() {
  const binding = exactTarget(process.argv.slice(2));
  const [executable, ...ownerArgs] = ownerArgv(process.env);

  const start = performance.now();
  let samples = 0;
  const mark = (event, extra) => {
    if (["input-dispatch", "input-ack", "output-after-input", "resize"].includes(event) && samples++ >= 48) return;
    console.error(JSON.stringify({ event, ...binding, ms: performance.now() - start, ...extra }));
  };
  const abort = new AbortController();
  const commands = createInterface({ input: process.stdin });
  commands.once("close", () => abort.abort());
  const runtime = await ghostty().catch(error => {
    commands.close();
    process.stdin.destroy();
    throw error;
  });
  if (abort.signal.aborted) { runtime.dispose(); return; }
  const client = sdkRelay.connect({
    start: () => spawn(executable, ownerArgs, { stdio: ["pipe", "pipe", "inherit"] }),
  });
  const owner = Promise.withResolvers();
  const deadline = setTimeout(() => owner.reject(Error("Owner negotiation timed out.")), 6000);
  let negotiated = false;
  const unsubscribe = client.subscribe({ onConnectionState(state) {
    if (state === "ready") {
      negotiated = true;
      owner.resolve();
    } else if (negotiated && !abort.signal.aborted) {
      process.stdout.write(JSON.stringify({ kind: "error", token: binding.token, code: "disconnected",
        message: `Lost the Effort owner connection. ${resync}` }) + "\n");
      abort.abort();
    }
  } });
  const detach = () => {
    owner.reject(Error("Terminal closed."));
    client.stop();
  };
  abort.signal.addEventListener("abort", detach, { once: true });
  let latestFrame, waitingForDrain = false;
  const flush = () => {
    waitingForDrain = false;
    if (!latestFrame || abort.signal.aborted) return;
    const event = latestFrame;
    latestFrame = undefined;
    emit(event);
  };
  function emit(event) {
    if (event.kind === "frame" && process.stdout.writableNeedDrain) {
      latestFrame = event;
      if (!waitingForDrain) {
        waitingForDrain = true;
        process.stdout.once("drain", flush);
      }
      return;
    }
    process.stdout.write(JSON.stringify(event) + "\n");
  }
  const attachment = runAttachment({
    binding, runtime, signal: abort.signal, emit, mark, retire: () => abort.abort(),
    authorize: async () => {
      client.start();
      await owner.promise;
      return attachExactly(binding, params => client.requestEngine("terminal.attach", params));
    },
  });
  commands.on("line", line => {
    try { attachment.command(JSON.parse(line)); }
    catch { abort.abort(); }
  });
  try { await attachment.done; }
  finally {
    clearTimeout(deadline);
    unsubscribe();
    abort.abort();
    process.stdout.off("drain", flush);
    commands.close();
    process.stdin.destroy();
    runtime.dispose();
  }
}

// Node names the module by its real path, and argv by the one it was started with.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  bridge().catch(error => {
    const token = process.argv[6];
    process.stdout.write(JSON.stringify({ kind: "error", token, message: error.message }) + "\n");
    process.exitCode = 1;
  });
}
