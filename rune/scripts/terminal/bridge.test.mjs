import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { frame, ghostty, restore } from "./bridge.mjs";

const bridge = fileURLToPath(new URL("bridge.mjs", import.meta.url));
const wire = fileURLToPath(new URL("../../../engine/protocol/wire-v1.fixtures.json", import.meta.url));

test("a host-qualified remote target never starts the local relay", () => {
  const result = spawnSync(process.execPath, [bridge, "studio", "Proof", "session:fixture", "block:fixture"], {
    env: { ...process.env, REX_EFFORT_ENGINE_EXECUTABLE: "/must-not-run" }, encoding: "utf8", timeout: 2000,
  });
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stdout).message, /exact local effort, session and block/);
});

test("a bridge started through a symlinked path runs", async t => {
  const dir = await mkdtemp(join(tmpdir(), "rune-bridge-link-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await symlink(dirname(bridge), join(dir, "terminal"));
  const result = spawnSync(process.execPath, [join(dir, "terminal", "bridge.mjs"), "studio", "Proof", "session:fixture", "block:fixture"], {
    env: { ...process.env, REX_EFFORT_ENGINE_EXECUTABLE: "/must-not-run" }, encoding: "utf8", timeout: 2000,
  });
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stdout).message, /exact local effort, session and block/);
});

test("an owner that goes away ends the attachment with its reason, not a crash", { timeout: 10_000 }, async t => {
  // Greets, negotiates, and exits instead of answering the attach.
  const owner = `
    const say = frame => process.stdout.write(JSON.stringify(frame) + "\\n");
    const { result } = JSON.parse(require("fs").readFileSync(${JSON.stringify(wire)}, "utf8")).discovery[1];
    result.protocol.operations.push("terminal.attach");
    say({ version: 1, engine: "typescript", link: "up" });
    require("readline").createInterface({ input: process.stdin }).on("line", line => {
      const { id, op } = JSON.parse(line);
      if (op === "ping") say({ id, result });
      else process.exit(0);
    });`;
  const child = spawn(process.execPath, [bridge, "local", "Proof", "", "block:fixture", "token-1"], {
    env: { ...process.env, RUNE_TERMINAL_OWNER: JSON.stringify([process.execPath, "-e", owner]) },
  });
  t.after(() => child.kill());
  const [stdout, stderr, [status]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, "exit")]);
  const last = JSON.parse(stdout.trim().split("\n").at(-1));
  assert.deepEqual([last.kind, last.token, last.code], ["error", "token-1", "disconnected"]);
  assert.match(last.message, /Lost the Effort owner connection/);
  assert.equal(status, 0, stderr);
});

test("Ghostty retains the normal screen behind a snapshot of a full-screen harness", async () => {
  const runtime = await ghostty();
  try {
    const source = runtime.createTerminal({ cols: 40, rows: 8 });
    for (let n = 0; n < 30; n++) source.write(`History ${n} 雪\r\n`);
    source.write("\x1b[?1049h\x1b[2J\x1b[H\x1b[31m雪\x1b[m READY\x1b[?2004h");
    const terminal = runtime.createTerminal();
    restore(terminal, source.snapshot());

    const full = frame(terminal);
    assert.equal(terminal.bufferState().screen, "alternate");
    assert.match(full.lines[0].text, /^雪 READY/);
    const [wide, following] = full.lines[0].runs;
    assert.deepEqual([wide.x, wide.width, following.x], [0, 2, 2]);
    assert.notEqual(wide.fg, following.fg);
    assert.equal(Buffer.from(terminal.paste("a雪")).toString(), "\x1b[200~a雪\x1b[201~");
    assert.deepEqual([...terminal.key({ code: "KeyC", modifiers: 2 })], [3]);

    terminal.write("\x1b[?1049l");
    terminal.scrollToTop();
    const top = frame(terminal);
    assert.equal(top.offset, 0);
    assert.match(top.lines[0].text, /^History 0 雪/);
    const { cellHeightPx, cellWidthPx } = terminal.geometry;
    terminal.pointer({ action: "press", button: "left", x: 1, y: cellHeightPx / 2, forceSelection: true });
    terminal.pointer({ action: "motion", anyButtonPressed: true, x: cellWidthPx * 12, y: cellHeightPx / 2, forceSelection: true });
    terminal.pointer({ action: "release", button: "left", x: cellWidthPx * 12, y: cellHeightPx / 2, forceSelection: true });
    assert.equal(terminal.getSelection({ trim: true }), "History 0 雪");
    assert.ok(frame(terminal).lines[0].runs.some(run => run.bg !== top.background));
  } finally { runtime.dispose(); }
});

test("selection composites the Ghostty highlight and keeps selected glyphs readable", async () => {
  const runtime = await ghostty();
  try {
    const terminal = runtime.createTerminal({ cols: 40, rows: 8 });
    const selection = "Rune 雪 café e\u0301";
    terminal.write(selection);
    const { cellHeightPx, cellWidthPx } = terminal.geometry;
    const point = { button: "left", y: cellHeightPx / 2, forceSelection: true };
    terminal.pointer({ ...point, action: "press", x: 1 });
    terminal.pointer({ ...point, action: "motion", anyButtonPressed: true, x: cellWidthPx * 15 });
    terminal.pointer({ ...point, action: "release", x: cellWidthPx * 15 });
    const exactCopy = () => terminal.getSelection({ format: "plain", unwrap: true, trim: true });
    assert.equal(exactCopy(), selection);

    const first = focused => frame(terminal, focused).lines[0].runs[0];
    const pairs = focused => [first(focused).fg, first(focused).bg];
    assert.deepEqual(pairs(true), [0xc5c8c6, 0x4f5253]);
    assert.deepEqual(pairs(false), [0xc5c8c6, 0x36383a]);

    // An authored color stays intact when it is readable. Equal or nearly equal colors need repair.
    await terminal.setTheme({ selectionBackground: "#f0f0f0", selectionForeground: "#123456" });
    assert.deepEqual(pairs(true), [0x123456, 0xf0f0f0]);
    await terminal.setTheme({ selectionBackground: "#f0f0f0", selectionForeground: "#f0f0f0" });
    assert.deepEqual(pairs(true), [0x000000, 0xf0f0f0]);
    await terminal.setTheme({ selectionBackground: "#555555", selectionForeground: "#585858" });
    assert.deepEqual(pairs(true), [0xffffff, 0x555555]);
    assert.equal(exactCopy(), selection);
  } finally { runtime.dispose(); }
});

test("retired authorization, resize, close and paste stay on their original attachments", { timeout: 5000 }, async t => {
  const { runAttachment } = await import("./bridge.mjs");
  const runtime = await ghostty();
  t.after(() => runtime.dispose());
  const snapshot = runtime.createTerminal({ cols: 68, rows: 30 }).snapshot();
  const diagnostics = [];
  const runs = [];
  const turn = () => new Promise(resolve => setImmediate(resolve));
  function candidate(token, block, through = 1) {
    const binding = { token, host: "local", effort: "Fixture", session: "session:fixture", block };
    const authorization = Promise.withResolvers();
    const resizeSize = Promise.withResolvers();
    const pasteAck = Promise.withResolvers();
    const packets = [{ kind: "snapshot", bytes: snapshot }];
    const events = [], writes = [], sizes = [];
    let reader, closes = 0, heldSize = false, heldWrite = false;
    const stream = {
      identity: { session: binding.session, block },
      read: () => packets.length ? Promise.resolve(packets.shift()) : (reader = Promise.withResolvers()).promise,
      size: (permit = true) => permit && heldSize ? resizeSize.promise :
        Promise.resolve({ columns: 68, rows: 30, owned: false, revision: 4, through }),
      resize: (cols, rows, revision) => {
        sizes.push({ cols, rows, revision });
        return Promise.resolve({ columns: cols, rows, owner: false, revision: revision + 1, through });
      },
      input: async bytes => { writes.push(bytes); if (heldWrite) await pasteAck.promise; },
      close: () => { closes++; reader?.reject(Error("closed")); },
    };
    const abort = new AbortController();
    const batch = runAttachment({
      binding, runtime, signal: abort.signal,
      authorize: () => authorization.promise,
      emit: event => events.push(event),
      mark: (event, fields) => diagnostics.push({ ...binding, event, ...fields }),
      schedule: callback => { queueMicrotask(callback); },
    });
    runs.push(batch.done);
    return {
      binding, events, writes, sizes, get closes() { return closes; },
      release: () => authorization.resolve(() => stream),
      reject: () => authorization.reject(Error("authorization refused")),
      close: () => abort.abort(),
      command: (type, fields, token = binding.token) => batch.command({ token, type, ...fields }),
      packet: packet => { if (reader) { reader.resolve(packet); reader = undefined; } else packets.push(packet); },
      holdSize: () => { heldSize = true; },
      releaseSize: () => resizeSize.resolve({ columns: 68, rows: 30, owned: false, revision: 7, through }),
      holdWrite: () => { heldWrite = true; },
      interruptWrite: () => pasteAck.reject(Error("uncertain delivery")),
    };
  }

  const late = candidate("late", "block:a");
  const refused = candidate("refused", "block:a");
  late.close();
  refused.close();
  const b = candidate("b", "block:b", 2);
  b.release();
  await turn();
  b.command("focus", { focused: true });
  b.command("text", { data: "before ordered grid" });
  assert.deepEqual(b.events, []);
  assert.deepEqual(b.writes, []);
  b.packet({ kind: "grid", columns: 70, rows: 32, owned: true });
  await turn();
  assert.deepEqual(b.events.map(event => event.kind), ["ready", "frame"]);
  assert.equal(b.events[1].cols, 70);
  late.release();
  refused.reject();
  b.command("resize", { cols: 94, rows: 12 }, late.binding.token);
  b.command("close", {}, late.binding.token);
  b.command("resize", { cols: 94, rows: 12 });
  b.command("focus", { focused: true });
  b.command("resize", { cols: 94, rows: 12 });
  b.command("text", { data: "to B" });
  await turn();
  assert.deepEqual(late.events, []);
  assert.deepEqual(refused.events, []);
  assert.equal(late.closes, 0);
  assert.deepEqual(b.writes, ["to B"]);
  assert.deepEqual(b.sizes, []);

  b.holdSize();
  b.packet({ kind: "grid", columns: 70, rows: 32, owned: false });
  await turn();
  b.close();
  const a = candidate("a-new", "block:a");
  a.release();
  await turn();
  b.releaseSize();
  await turn();
  assert.deepEqual(b.sizes, []);
  assert.equal(b.closes, 1);
  assert.equal(a.closes, 0);
  assert.deepEqual(a.writes, []);
  a.command("focus", { focused: true });
  a.command("resize", { cols: 82, rows: 28 });
  await turn();
  assert.deepEqual(a.sizes, [{ cols: 82, rows: 28, revision: 4 }]);

  a.holdWrite();
  a.command("paste", { data: "once" });
  a.command("text", { data: "discard when paste is unconfirmed" });
  a.interruptWrite();
  await turn();
  assert.equal(a.events.at(-1).code, "input-uncertain");
  assert.equal(a.closes, 1);

  const overflow = candidate("overflow", "block:a");
  overflow.release();
  await turn();
  overflow.command("focus", { focused: true });
  overflow.holdWrite();
  overflow.command("text", { data: "in flight" });
  for (let n = 0; n < 32; n++) overflow.command("text", { data: "queued" });
  overflow.command("text", { data: "over capacity" });
  assert.equal(overflow.events.at(-1).code, "overflow");
  assert.equal(overflow.closes, 1);
  overflow.interruptWrite();
  const refreshed = candidate("a-refresh", "block:a");
  refreshed.release();
  await turn();
  assert.deepEqual(refreshed.writes, []);
  refreshed.command("focus", { focused: true });
  refreshed.command("text", { data: "fresh" });
  await turn();
  assert.deepEqual(a.writes, ["once"]);
  assert.deepEqual(refreshed.writes, ["fresh"]);
  refreshed.command("close");
  assert.equal(refreshed.closes, 1);
  await Promise.all(runs);
  assert.ok(diagnostics.some(d => d.token === "a-new" && d.event === "resize" && d.requestRevision === 4 && !d.owned));
  assert.ok(diagnostics.some(d => d.token === "overflow" && d.event === "closed" && d.inputQueueHighWater === 32));
  t.diagnostic(JSON.stringify(diagnostics));
});

test("signed Rex grids fence resize and transport overflow requires a fresh snapshot", { timeout: 5000 }, async t => {
  const { runAttachment } = await import("./bridge.mjs");
  const { prepareRexTerminal, RexTerminal } = await import("../../../apps/desktop/src/main/rexTerminal.ts");
  const runtime = await ghostty();
  t.after(() => runtime.dispose());
  const source = runtime.createTerminal({ cols: 68, rows: 30 });
  const binding = { token: "protocol", host: "local", effort: "Fixture", session: "session:fixture", block: "block:protocol" };
  const controller = new AbortController();
  t.after(() => controller.abort());
  const ready = Promise.withResolvers(), frameReady = Promise.withResolvers();
  const sizeHeld = Promise.withResolvers(), resized = Promise.withResolvers();
  const events = [], diagnostics = [], operations = [], sockets = [];
  const deliver = data => sockets.find(socket => socket.path === "data").onmessage({ data });
  const grid = (cols, rows, owner) =>
    Buffer.from(`\x1b_rex1;0;${JSON.stringify({ type: "resize", cols, rows, owner })}\x1b\\`);
  let sizeQueries = 0;
  let columns = 68, rows = 30;
  t.mock.method(RexTerminal.prototype, "socket", path => {
    const socket = {
      path, readyState: 1,
      close() { socket.readyState = 3; },
      send(data) {
        if (path === "data") {
          const hello = Buffer.alloc(32);
          hello[0] = 129;
          queueMicrotask(() => { deliver(hello); deliver(Buffer.from(source.snapshot())); });
          return;
        }
        const request = JSON.parse(data);
        const reply = payload => socket.onmessage({ data: JSON.stringify({ type: "response", id: request.id, payload }) });
        if (request.type === "hello") {
          queueMicrotask(() => socket.onmessage({ data: '{"type":"welcome"}' }));
          return;
        }
        operations.push([request.method, request.payload.block_id]);
        if (request.method.endsWith(".size")) {
          const answer = () => reply({ columns, rows, owner: null });
          if (++sizeQueries === 2) sizeHeld.resolve(answer);
          else queueMicrotask(answer);
        } else if (request.method.endsWith(".resize")) {
          ({ columns, rows } = request.payload.args);
          queueMicrotask(() => { deliver(grid(columns, rows, null)); reply({}); });
        } else queueMicrotask(() => reply({ ticket: "" }));
      },
    };
    sockets.push(socket);
    queueMicrotask(() => socket.onopen());
    return socket;
  });

  const attachment = runAttachment({
    binding, runtime, signal: controller.signal,
    authorize: () => prepareRexTerminal(binding, async target => {
      assert.deepEqual(target, { host: binding.host, effort: binding.effort, block: binding.block });
      return { ...binding, socketPath: "/tmp/rune-fixture.sock", rexHost: "fixture", apiRevision: 31 };
    }),
    schedule: callback => { queueMicrotask(callback); },
    emit: event => {
      events.push(event);
      if (event.kind === "frame") {
        ready.resolve();
        if (event.cols === 76) frameReady.resolve();
      }
    },
    mark: (event, details) => {
      diagnostics.push({ ...binding, event, ...details });
      if (event === "resize") resized.resolve(details);
    },
  });
  const command = (type, fields) => attachment.command({ type, token: binding.token, ...fields });
  await ready.promise;
  command("focus", { focused: true });
  command("resize", { cols: 86, rows: 34 });
  const releaseOldSize = await sizeHeld.promise;
  deliver(grid(76, 31, "test-owner"));
  await frameReady.promise;
  releaseOldSize();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!operations.some(([method]) => method.endsWith(".resize")));
  deliver(grid(76, 31, null));
  command("resize", { cols: 86, rows: 34 });
  assert.deepEqual(await resized.promise, { columns: 86, rows: 34, owned: false, revision: 3, requestRevision: 2, through: 4 });
  command("text", { data: "fixture" });
  assert.ok(operations.some(([method, recipient]) => method.endsWith(".write") && recipient === binding.block));

  // A drained burst reports its transport backlog peak once.
  deliver(Buffer.concat(Array.from({ length: 8 }, () => grid(86, 34, null))));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(diagnostics.filter(d => d.event === "output-queue").map(d => [d.peak, d.capacity]), [[7, 4096]]);

  // Each signed grid becomes an ordered packet. Keeping delivery in this turn holds the read loop.
  const queuedHighWater = 4096;
  const update = grid(86, 34, null);
  deliver(Buffer.concat(Array.from({ length: queuedHighWater + 1 }, () => update)));
  assert.deepEqual(sockets.map(socket => socket.readyState), [1, 1]);
  deliver(update);
  assert.deepEqual(sockets.map(socket => socket.readyState), [3, 3]);
  await attachment.done;
  assert.equal(events.at(-1).code, "overflow");
  assert.match(events.at(-1).message, /fresh Rex snapshot/);
  assert.deepEqual(sockets.map(socket => socket.readyState), [3, 3]);
  assert.equal(diagnostics.at(-1).reason, "overflow");
  t.diagnostic(JSON.stringify({ queuedOutputPacketsHighWater: queuedHighWater, diagnostics }));
});

test("the window's owner argv and an owner-resolved Rex session are accepted, nothing looser", async () => {
  const { attachExactly, exactTarget, ownerArgv } = await import("./bridge.mjs");
  const owner = ["/Rune.app/Contents/MacOS/effort-rune", "--engine-relay", "/engine", "serve", "--connect"];
  assert.deepEqual(ownerArgv({ RUNE_TERMINAL_OWNER: JSON.stringify(owner) }), owner);
  for (const bad of ["[]", "[1]", "{}"]) assert.throws(() => ownerArgv({ RUNE_TERMINAL_OWNER: bad }), /not an argv/);
  // Without the window's argv only a disposable stage's owner is reached.
  assert.throws(() => ownerArgv({ REX_EFFORT_ENGINE_EXECUTABLE: "/engine" }), /disposable Effort owner/);
  assert.deepEqual(ownerArgv({ REX_EFFORT_ENGINE_EXECUTABLE: "/e", REX_EFFORT_HOME: "/h", REX_EFFORT_STATE: "/s" }),
    ["/e", "serve", "--connect"]);

  assert.equal(exactTarget(["local", "Atlas", "", "block:a", "t-1"]).session, "");
  for (const argv of [["local", "Atlas", "atlas", "block:a", "t"], ["local", "Atlas", "", "a", "t"],
    ["local", "", "", "block:a", "t"], ["local", "Atlas", "", "block:a", "t;x"]])
    assert.throws(() => exactTarget(argv), /exact local|token/, argv.join(" "));

  const binding = exactTarget(["local", "Atlas", "", "block:a", "t-1"]);
  const asked = [];
  const attachment = session => ({ host: "local", effort: "Atlas", block: "block:a", session,
    rexHost: "rex", socketPath: "/tmp/rex.sock", apiRevision: 1 });
  await attachExactly(binding, async params => { asked.push(params); return attachment("session:one"); });
  assert.deepEqual(asked, [{ host: "local", effort: "Atlas", block: "block:a" }]);
  assert.equal(binding.session, "session:one");
  // Once pinned, the owner is asked for that session, and an answer naming another is refused.
  await attachExactly(binding, async params => { asked.push(params); return attachment("session:one"); });
  assert.deepEqual(asked[1], { host: "local", effort: "Atlas", block: "block:a", session: "session:one" });
  await assert.rejects(attachExactly(binding, async () => attachment("session:two")));
  assert.equal(binding.session, "session:one");
});
