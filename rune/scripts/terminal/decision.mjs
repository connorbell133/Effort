// EFT-359 go/no-go replay. Source a two-worker stage's env.sh, then run one client at a time.
// Both clients run the same sequence against the same two exact Rex workers and the same private owner.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inspectorAction } from "./inspector.mjs";

const [client, evidence] = process.argv.slice(2);
assert.ok(["rune", "electron", "remote"].includes(client) && evidence, "Pass rune|electron|remote and an evidence directory");
const env = process.env;
const { RUNE_TERMINAL_EFFORT: effort, RUNE_TERMINAL_SESSION: session, RUNE_TERMINAL_BLOCK: A, RUNE_TERMINAL_ALT_BLOCK: B } = env;
assert.ok(/^Rune357-/.test(effort) && /^session:/.test(session) && /^block:/.test(A) && /^block:/.test(B) && A !== B);
assert.equal(env.RUNE_TERMINAL_ALT_SESSION, session);
const stage = dirname(realpathSync(env.REX_EFFORT_STATE));
assert.match(stage, /^\/private\/tmp\/eft357\.[^/]+$/);
const socket = join(env.REX_EFFORT_STATE, "serve.sock");
const out = resolve(evidence);
mkdirSync(out, { recursive: true });
const root = fileURLToPath(new URL("../../../", import.meta.url));
const record = env.RUNE_TERMINAL_RECORD === "1";
// The recorded pass is the same sequence with fewer repetitions, inside Rune's 300 s recording limit.
const [echoes, burstCount, soakCycles] = record ? [10, 1, 0] : [40, 3, 20];
const names = { [A]: env.RUNE_TERMINAL_NAME, [B]: env.RUNE_TERMINAL_ALT_NAME };
const label = worker => (worker === A ? "A" : "B");
const receipts = [];
const log = (event, fields = {}) => {
  const entry = { client, event, wallMs: Date.now(), ...fields };
  receipts.push(entry);
  console.log(JSON.stringify(entry));
};
const exact = (purpose, worker) => `${purpose}:local:${session}:${worker}`;

// Independent observers: Rex itself, each worker's own input ledger, and the private owner's request journal.
const rex = (...args) => execFileSync("rex", ["--autostart=false", ...args], { encoding: "utf8", timeout: 4000 });
const capture = worker => rex("block", "capture", "-s", session, "-b", worker, "--trim");
const size = worker => JSON.parse(rex("block", "call", "-s", session, "-b", worker, "size"));
const ledger = worker => {
  const path = join(stage, `ledger-${names[worker]}.jsonl`);
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
};
const tally = () => Object.fromEntries([A, B].map(worker => {
  const events = ledger(worker);
  return [label(worker), { events: events.length, pastes: events.filter(e => e.kind === "paste").length,
    x: events.filter(e => e.kind === "key" && e.value === 120).length }];
}));
const attaches = () => (existsSync(env.RUNE_TERMINAL_LOG) ? readFileSync(env.RUNE_TERMINAL_LOG, "utf8") : "").split("\n").filter(line => line.includes("terminal.attach"))
  .map(line => { try { const p = JSON.parse(line).params ?? {}; return { host: p.host ?? null, effort: p.effort, session: p.session ?? null, block: p.block }; } catch { return { unparsed: true }; } });

function sample(pid) {
  const rows = execFileSync("ps", ["-ax", "-o", "pid=,ppid=,rss=,%cpu="], { encoding: "utf8" }).trim()
    .split("\n").map(row => row.trim().split(/\s+/).map(Number));
  const descendant = parent => rows.filter(row => row[1] === parent).flatMap(row => [row, ...descendant(row[0])]);
  const all = [...rows.filter(row => row[0] === pid), ...descendant(pid)];
  return { rssKiB: all.reduce((total, row) => total + row[2], 0), cpuPct: all.reduce((total, row) => total + row[3], 0), processes: all.length };
}
// The fixture reset (f) clears echo, late and burst counters. Trust "Ready" only after that worker logged the reset.
async function reset(ui, worker) {
  const before = ledger(worker).length;
  await ui.type("f");
  for (let n = 0; n < 80 && !ledger(worker).slice(before).some(e => e.kind === "key" && e.value === 102); n++) await delay(25);
  assert.ok(ledger(worker).slice(before).some(e => e.kind === "key" && e.value === 102), `${label(worker)} did not receive the reset`);
  await ui.shows("Ready");
  log("fresh-ready", { worker, ledgerOffset: before });
}
const memory = (pid, phase) => log("memory", { phase, ...sample(pid) });
async function idle(pid, phase) {
  if (record) return;
  const readings = [];
  for (let n = 0; n < 10; n++) { await delay(1000); readings.push(sample(pid)); }
  log("idle", { phase, readings });
}
// Optional macOS foreground probe (a helper printing NSWorkspace's frontmost PID). Inspector focus is reported separately.
const foreground = pid => env.RUNE_TERMINAL_FRONTMOST
  ? { frontmostPid: Number(execFileSync(env.RUNE_TERMINAL_FRONTMOST, ["frontmost"], { encoding: "utf8" }).trim()), appPid: pid } : null;
const quantiles = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { n: sorted.length, min: sorted[0], p50: at(0.5), p90: at(0.9), p99: at(0.99), max: sorted.at(-1) };
};

// Stop the private owner that holds this stage's socket, observe the client, then start a fresh owner.
async function restartOwner(observe) {
  const pid = Number(readFileSync(join(stage, "owner.pid"), "utf8"));
  const holders = [...new Set(execFileSync("lsof", ["-t", socket], { encoding: "utf8" }).trim().split("\n").map(Number))];
  assert.deepEqual(holders, [pid], "the recorded private owner must hold the stage socket");
  process.kill(pid, "SIGTERM");
  for (let n = 0; n < 50 && existsSync(socket); n++) await delay(100);
  const stopped = Date.now();
  const during = await observe();
  if (!existsSync(socket)) {
    const logFile = openSync(join(stage, "owner.log"), "a");
    const owner = spawn(env.REX_EFFORT_ENGINE_EXECUTABLE, ["serve", "--daemon"], { detached: true, stdio: ["ignore", logFile, logFile] });
    owner.unref();
    for (let n = 0; n < 50 && !existsSync(socket); n++) await delay(150);
  }
  assert.ok(existsSync(socket), "the private owner did not return");
  const next = [...new Set(execFileSync("lsof", ["-t", socket], { encoding: "utf8" }).trim().split("\n").map(Number))];
  assert.equal(next.length, 1);
  writeFileSync(join(stage, "owner.pid"), `${next[0]}\n`);
  log("owner-restarted", { stoppedPid: pid, ownerPid: next[0], outageMs: Date.now() - stopped, during });
}

// The two clients implement the same verbs. The sequence below is shared.
async function runeClient() {
  const app = spawn(env.RUNE_TERMINAL_BINARY ?? join(root, "rune/target/release/examples/rex-terminal"),
    ["--inspect-socket", "stdin"], { cwd: out, env: { ...env, RUNE_TERMINAL_RESTORE: "" }, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: app.stdout });
  const requests = new Map();
  let next = 0;
  lines.on("line", line => { try { const reply = JSON.parse(line); requests.get(reply.id)?.(reply); } catch { /* diagnostics */ } });
  const rpc = (method, params = {}) => new Promise((done, fail) => {
    const id = ++next;
    const stop = setTimeout(() => { requests.delete(id); fail(Error(`Rune ${method} timed out`)); }, 8000);
    requests.set(id, reply => {
      requests.delete(id);
      clearTimeout(stop);
      if (reply.error) fail(Error(`${method}: ${reply.error.message}`)); else done(reply.result);
    });
    app.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
  const all = state => flatten(state.tree.accessibility);
  const node = (state, purpose, worker) => all(state).find(item => item.key === exact(purpose, worker));
  const key = (name, mods) => rpc("input", { event: { type: "key", name, ...mods }, awaitFrame: false });
  let selected = A;
  // The locked console needs a neutral key to flush the tree. F13 is not sent to the worker.
  const until = async (purpose, accept, ms = 8000) => {
    const deadline = performance.now() + ms;
    let state;
    do {
      state = await rpc("tree");
      if (accept(state)) return state;
      await key("F13");
    } while (performance.now() < deadline);
    writeFileSync(join(out, `rune-timeout-${purpose.replace(/\W+/g, "-")}.json`), JSON.stringify(state, null, 2));
    throw Error(`Rune did not show ${purpose}`);
  };
  const action = (purpose, verb, worker) => inspectorAction({
    verb,
    read: async () => {
      const state = await rpc("tree");
      const control = node(state, purpose, worker);
      assert.ok(control?.description && control.actions.includes(verb), `${purpose} ${verb}`);
      return { revision: state.revision, control, rect: state.tree.elements.find(e => e.key === control.key)?.rect };
    },
    act: (revision, key) => rpc("action", { revision, key, action: verb, awaitFrame: false }),
    nudge: () => key("F13"),
    click: (control, x, y) => {
      log("inspector-click", { control });
      return rpc("input", { event: { type: "click", x, y }, awaitFrame: false });
    },
  });
  const focusedKey = state => all(state).find(n => n.states?.includes("focused"))?.key ?? null;
  return {
    pid: app.pid,
    async start() {
      await rpc("hello");
      if (record) {
        await rpc("record.start", { path: join(out, "rune.mp4"), fps: 24, maxDuration: 300 });
        log("record-start");
      }
      // Two proof worker tabs add 44pt. This keeps the established 546 × 498 pt terminal viewport.
      await rpc("window.resize", { width: 562, height: 634, awaitFrame: false });
      const state = await until("chat", s => node(s, "terminal-chat", A)?.states?.includes("selected"));
      return { chatSelected: true, terminalInput: !!node(state, "terminal-input", A) };
    },
    async openTerminal(worker) {
      await action("terminal-toggle", "click", worker);
      const state = await until("terminal input focus", s => node(s, "terminal-input", worker)?.states?.includes("focused"));
      const surface = state.tree.elements.find(e => e.key === exact("terminal-surface", worker)).rect;
      return { viewport: [surface[2], surface[3] - 32], focus: focusedKey(state) };
    },
    async select(worker, settle = true) {
      if (worker !== selected) await action("terminal-worker", "click", worker);
      selected = worker;
      if (!settle) return null;
      const state = await until(`${label(worker)} restored`, s =>
        node(s, "terminal-worker", worker)?.states?.includes("selected") && node(s, "terminal-input", worker));
      return this.identity(state, worker);
    },
    identity(state, worker) {
      const tab = node(state, "terminal-worker", worker);
      const other = worker === A ? B : A;
      return { displayed: tab.key, name: tab.name, role: tab.role, description: tab.description, actions: tab.actions,
        states: tab.states, status: node(state, "terminal-status", worker)?.name ?? null,
        input: node(state, "terminal-input", worker)?.key ?? null, otherInput: !!node(state, "terminal-input", other), focus: focusedKey(state) };
    },
    async displayed() { return this.identity(await rpc("tree"), selected); },
    async rapid(sequence) { for (const worker of sequence) await this.select(worker, false); },
    async type(text) { for (const ch of text) await key(ch); },
    async press(name, mods) { await key(name, mods); },
    async paste(text) { await rpc("input", { awaitFrame: false, events: [{ clipboard: text }, { type: "key", name: "v", cmd: true }] }); },
    async shows(text, ms) { await until(text, s => all(s).some(n => n.name?.includes(text)), ms); },
    async visible(text) { return all(await rpc("tree")).some(n => n.name?.includes(text)); },
    async grid() { return all(await rpc("tree")).map(n => n.name ?? "").find(n => /^Grid \d+x\d+/.test(n))?.match(/\d+x\d+/)[0] ?? null; },
    async gridChange(previous) {
      const state = await until(`grid other than ${previous}`, s => {
        const grid = all(s).map(n => n.name ?? "").find(n => /^Grid \d+x\d+/.test(n))?.match(/\d+x\d+/)[0];
        return grid && grid !== previous;
      });
      return all(state).map(n => n.name ?? "").find(n => /^Grid \d+x\d+/.test(n)).match(/\d+x\d+/)[0];
    },
    async resize(big) { await rpc("window.resize", big ? { width: 650, height: 650, awaitFrame: false } : { width: 562, height: 634, awaitFrame: false }); },
    async shiftTab() {
      await key("Tab", { shift: true });
      return focusedKey(await until("controls focus", s => node(s, "terminal-toggle", selected)?.states?.includes("focused")));
    },
    async chat() {
      await action("terminal-chat", "click", selected);
      const state = await until("chat closed", s => !node(s, "terminal-input", A) && !node(s, "terminal-input", B));
      return { focus: focusedKey(state), inputs: 0 };
    },
    async afterOwnerLoss() {
      const state = await until("owner loss", s => !node(s, "terminal-input", selected), 8000);
      return { status: node(state, "terminal-status", selected)?.name ?? null, focus: focusedKey(state), input: false };
    },
    async snap(name) { await rpc("snap", { path: join(out, `rune-${name}.png`) }); },
    async tree(name) { writeFileSync(join(out, `rune-${name}.json`), JSON.stringify(await rpc("tree"), null, 2)); },
    async close() {
      const stopped = once(app, "exit");
      if (app.exitCode === null && app.signalCode === null) {
        if (record) await rpc("record.stop").catch(error => log("record-stop-error", { message: error.message }));
        await rpc("quit").catch(() => app.kill());
        await Promise.race([stopped, delay(1500).then(() => { if (app.exitCode === null) app.kill(); })]);
      }
      lines.close();
    },
  };
}

async function electronClient() {
  const desktop = join(root, "apps/desktop");
  const require = createRequire(join(desktop, "package.json"));
  const { _electron } = require("playwright-core");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise(done => server.close(done));
  const app = await _electron.launch({ executablePath: env.RUNE_TERMINAL_ELECTRON ?? require("electron"),
    args: [desktop], env: { ...env, REX_EFFORT_HTTP_PORT: String(port), REX_EFFORT_USER_DATA: join(stage, "electron") },
    ...(record ? { recordVideo: { dir: out, size: { width: 1216, height: 600 } } } : {}), timeout: 15000 });
  const page = await app.firstWindow();
  if (record) log("record-start");
  await page.emulateMedia({ colorScheme: "dark" });
  const window = await app.browserWindow(page);
  await window.evaluate(win => win.setContentSize(1216, 600));
  const route = worker => `#/local/${effort}/${encodeURIComponent(worker)}`;
  const navigate = hash => page.evaluate(hash => { location.hash = hash; }, hash);
  const toggle = page.locator("[data-terminal-toggle]");
  const chatButton = page.locator('[aria-label="Conversation view"]').getByRole("button", { name: "Chat", exact: true });
  const pane = page.locator("[data-terminal-block]");
  const iframe = page.frameLocator("[data-terminal-block] iframe");
  const painted = () => page.locator("[data-terminal-block] iframe[data-painted]").waitFor({ timeout: 10000 });
  const active = () => page.evaluate(() => {
    const el = document.activeElement;
    return el ? { tag: el.tagName, text: el.textContent?.trim().slice(0, 40) ?? "", toggle: el.hasAttribute("data-terminal-toggle") } : null;
  });
  let selected = A;
  const identity = async worker => ({
    route: await page.evaluate(() => location.hash), attachedBlock: await pane.getAttribute("data-attached-block").catch(() => null),
    session: await pane.getAttribute("data-session").catch(() => null), requested: worker,
    header: (await page.locator("header").first().innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 160),
    terminalPressed: await toggle.getAttribute("aria-pressed").catch(() => null), focus: await active(),
  });
  return {
    pid: app.process().pid,
    async start() {
      await navigate(route(A));
      await toggle.waitFor({ timeout: 10000 });
      return { chatSelected: (await toggle.getAttribute("aria-pressed")) === "false", terminalInput: await pane.count() > 0 };
    },
    async openTerminal(worker) {
      await toggle.click();
      await painted();
      await page.waitForFunction(() => document.activeElement?.tagName === "IFRAME", null, { timeout: 8000 });
      const box = await pane.boundingBox();
      return { viewport: [box.width, box.height], grid: await pane.getAttribute("data-grid"), focus: await active(), worker };
    },
    async select(worker, settle = true) {
      await navigate(route(worker));
      selected = worker;
      if (!settle) return null;
      // Electron remembers Terminal per block, so a first visit settles on Chat.
      await page.waitForFunction(block => {
        const terminal = document.querySelector("[data-terminal-block]");
        const pressed = document.querySelector("[data-terminal-toggle]")?.getAttribute("aria-pressed");
        return terminal?.dataset.attachedBlock === block || (!terminal && pressed === "false" && location.hash.includes(encodeURIComponent(block)));
      }, worker, { timeout: 10000 });
      if (await pane.count()) await painted();
      return identity(worker);
    },
    async displayed() { return identity(selected); },
    async rapid(sequence) { for (const worker of sequence) await this.select(worker, false); },
    async type(text) { for (const ch of text) await page.keyboard.press(ch === " " ? "Space" : `Key${ch.toUpperCase()}`); },
    async press(name, mods) { await page.keyboard.press(mods?.shift ? `Shift+${name}` : name); },
    async paste(text) {
      await iframe.locator("body").evaluate((body, text) => {
        const doc = body.ownerDocument;
        const data = new doc.defaultView.DataTransfer();
        data.setData("text/plain", text);
        doc.activeElement.dispatchEvent(new doc.defaultView.ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
      }, text);
    },
    async shows(text, ms = 8000) { await iframe.getByText(text, { exact: false }).first().waitFor({ state: "attached", timeout: ms }); },
    async visible(text) { return (await iframe.getByText(text, { exact: false }).count().catch(() => 0)) > 0; },
    async grid() { return pane.getAttribute("data-grid").catch(() => null); },
    async gridChange(previous) {
      await page.waitForFunction(previous => { const grid = document.querySelector("[data-terminal-block]")?.dataset.grid; return grid && grid !== previous; }, previous, { timeout: 8000 });
      await painted();
      return pane.getAttribute("data-grid");
    },
    async resize(big) { await window.evaluate((win, big) => win.setContentSize(big ? 1056 : 1216, big ? 510 : 600), big); },
    async shiftTab() {
      await page.keyboard.press("Shift+Tab");
      await page.waitForFunction(() => document.activeElement?.hasAttribute("data-terminal-toggle"), null, { timeout: 5000 });
      return active();
    },
    async chat() {
      await chatButton.click();
      await pane.waitFor({ state: "detached", timeout: 8000 });
      return { focus: await active(), inputs: await pane.count() };
    },
    async afterOwnerLoss() {
      // Electron's Rex stream is direct. Record whether it stays attached while the owner is away.
      await delay(3000);
      return { attached: await pane.getAttribute("data-attached-block").catch(() => null), painted: await page.locator("[data-terminal-block] iframe[data-painted]").count(),
        error: (await page.locator("[data-terminal-block]").innerText().catch(() => "")).slice(0, 200), focus: await active() };
    },
    async snap(name) { await pane.screenshot({ path: join(out, `electron-${name}.png`), timeout: 5000 }).catch(error => log("snap-error", { name, message: error.message })); },
    async tree(name) {
      writeFileSync(join(out, `electron-${name}.json`), JSON.stringify(await identity(selected), null, 2));
      writeFileSync(join(out, `electron-${name}.aria.yml`), await page.locator("body").ariaSnapshot());
    },
    async close() { await app.close(); },
  };
}

async function remote() {
  // A peer host must never start a native attachment. Count owner attaches before and after.
  const before = attaches().length;
  const app = spawn(env.RUNE_TERMINAL_BINARY ?? join(root, "rune/target/release/examples/rex-terminal"), ["--inspect-socket", "stdin"],
    { cwd: out, env: { ...env, RUNE_TERMINAL_HOST: "studio", RUNE_TERMINAL_RESTORE: "1", RUNE_TERMINAL_ALT_BLOCK: "" }, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: app.stdout });
  const replies = [];
  lines.on("line", line => { try { replies.push(JSON.parse(line)); } catch { /* diagnostics */ } });
  const call = async (id, method, params = {}) => {
    app.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    for (let n = 0; n < 100; n++) { const reply = replies.find(r => r.id === id); if (reply) return reply.result; await delay(50); }
    throw Error(`remote ${method} timed out`);
  };
  await call(1, "hello");
  await delay(1500);
  const tree = await call(2, "tree");
  writeFileSync(join(out, "rune-remote-tree.json"), JSON.stringify(tree, null, 2));
  const nodes = (function walk(n) { return [n, ...(n.children ?? []).flatMap(walk)]; })(tree.tree.accessibility);
  const status = nodes.find(n => n.key === `terminal-status:studio:${session}:${A}`)?.name;
  const input = nodes.some(n => n.key?.startsWith("terminal-input:"));
  const exited = once(app, "exit");
  await call(3, "quit").catch(() => app.kill());
  await Promise.race([exited, delay(1500).then(() => app.kill())]);
  log("remote-capture-only", { status, input, attachesBefore: before, attachesAfter: attaches().length });
  assert.equal(status, "Use capture and navigation in Effort for a remote worker.");
  assert.equal(input, false);
  assert.equal(attaches().length, before);
}

async function decision() {
  const ui = client === "rune" ? await runeClient() : await electronClient();
  const workerCapture = () => ({ A: capture(A).split("\n").slice(0, 6), B: capture(B).split("\n").slice(0, 6) });
  try {
    // A shared stage keeps one A/B pair across clients. Ledger and journal offsets mark where this client starts.
    log("versions", { attachesAtStart: attaches().length, ledgerOffsets: { A: ledger(A).length, B: ledger(B).length },
      ledgers: tally(), sizes: { A: size(A), B: size(B) } });
    memory(ui.pid, "launch");

    // Chat → Terminal on worker A, with explicit focus.
    log("chat", await ui.start());
    const opened = await ui.openTerminal(A);
    log("chat-to-terminal", { worker: A, ...opened, displayed: await ui.displayed(), foreground: foreground(ui.pid) });
    await ui.shows("Rex full-screen fixture");
    await reset(ui, A);
    await ui.snap("ready");
    await ui.tree("ready");
    memory(ui.pid, "attached");
    await idle(ui.pid, "attached-idle");

    // Input latency distribution: automation input → echo visible in the client's own tree or DOM.
    const latency = [];
    for (let n = 1; n <= echoes; n++) {
      const began = performance.now();
      await ui.type("x");
      await ui.shows(`ECHO ${n}`);
      latency.push(performance.now() - began);
      if (n === 1) log("first-echo");
    }
    log("input-latency", { ms: latency.map(v => Math.round(v * 10) / 10), ...quantiles(latency), ledgers: tally() });
    memory(ui.pid, "after-latency");

    // Sustained output: three 2,000-line bursts. Rune reports its transport backlog through the sidecar.
    const bursts = [];
    for (let n = 1; n <= burstCount; n++) {
      const began = performance.now();
      await ui.type("b");
      await ui.shows(`BURST DONE ${n}`, 20000);
      bursts.push(performance.now() - began);
    }
    log("sustained-output", { linesPerBurst: 2000, ms: bursts.map(Math.round), ...quantiles(bursts) });
    memory(ui.pid, "after-bursts");

    // Late output on the same attachment.
    await ui.type("l");
    await ui.shows("LATE 1", 5000);
    log("late-output-same-worker", { capture: capture(A).includes("LATE 1") });

    // Resize the attached worker; the other worker's grid must not move.
    const resizeBefore = { A: size(A), B: size(B) };
    const gridBefore = await ui.grid();
    await ui.resize(true);
    const gridAfter = await ui.gridChange(gridBefore);
    await delay(500);
    const resizeAfter = { A: size(A), B: size(B) };
    log("resize", { worker: A, gridBefore, grid: gridAfter, before: resizeBefore, after: resizeAfter });
    assert.notDeepEqual([resizeAfter.A.columns, resizeAfter.A.rows], [resizeBefore.A.columns, resizeBefore.A.rows]);
    assert.deepEqual([resizeAfter.B.columns, resizeAfter.B.rows], [resizeBefore.B.columns, resizeBefore.B.rows]);
    await ui.resize(false);
    await ui.gridChange(gridAfter);
    await reset(ui, A);

    // First visit to worker B, then open Terminal there too.
    const toB = await ui.select(B);
    log("switch", { to: B, ...toB });
    if (client === "electron" && toB.terminalPressed !== "true") log("electron-first-visit", { note: "Terminal is remembered per block; opened explicitly" });
    log("terminal-b", { ...await ui.openTerminal(B), foreground: foreground(ui.pid) });
    await reset(ui, B);

    // Late output across a switch: B schedules output, the client immediately leaves for A.
    const lateBefore = tally();
    await ui.type("l");
    // Leave only after B's own ledger has the key, so its late output is certain to come.
    for (let n = 0; n < 40 && tally().B.events === lateBefore.B.events; n++) await delay(25);
    await ui.select(A, false);
    const seen = [];
    const end = performance.now() + 2500;
    while (performance.now() < end) { seen.push(await ui.visible("LATE")); await delay(100); }
    const onA = await ui.displayed();
    log("late-output-across-switch", { displayed: onA, lateVisibleOnA: seen.some(Boolean), polls: seen.length,
      rexB: capture(B).includes("LATE 1"), rexA: capture(A).includes("LATE 1"), ledgers: lateBefore });
    assert.ok(!seen.some(Boolean) && !capture(A).includes("LATE"), "B's late output appeared on A");
    await ui.select(B);
    await ui.shows("LATE 1");
    log("late-output-fresh-snapshot", { worker: B, displayed: await ui.displayed() });

    // Rapid switches: nine back-to-back worker changes ending on B, then input goes only to B.
    const rapidBefore = { attaches: attaches().length, ledgers: tally(), sizes: { A: size(A), B: size(B) } };
    const began = performance.now();
    await ui.rapid([A, B, A, B, A, B, A, B, A, B].slice(1));
    const settled = await ui.select(B);
    const settleMs = performance.now() - began;
    await ui.openTerminal(B);
    await ui.type("x");
    await ui.shows("ECHO 1");
    const rapidGrid = await ui.grid();
    await ui.resize(true);
    await ui.gridChange(rapidGrid);
    await delay(500);
    const rapidAfter = { attaches: attaches().length, ledgers: tally(), sizes: { A: size(A), B: size(B) } };
    log("rapid-switch", { switches: 9, settleMs, displayed: settled, before: rapidBefore, after: rapidAfter,
      ownerAttaches: attaches().slice(rapidBefore.attaches), grid: await ui.grid(), capture: workerCapture() });
    assert.equal(rapidAfter.ledgers.B.x, rapidBefore.ledgers.B.x + 1);
    assert.equal(rapidAfter.ledgers.A.events, rapidBefore.ledgers.A.events);
    assert.deepEqual([rapidAfter.sizes.A.columns, rapidAfter.sizes.A.rows], [rapidBefore.sizes.A.columns, rapidBefore.sizes.A.rows]);
    assert.notDeepEqual([rapidAfter.sizes.B.columns, rapidAfter.sizes.B.rows], [rapidBefore.sizes.B.columns, rapidBefore.sizes.B.rows]);
    const rapidBig = await ui.grid();
    await ui.resize(false);
    await ui.gridChange(rapidBig);
    memory(ui.pid, "after-rapid-switch");

    // A paste in flight at a switch reaches its original worker at most once and is never replayed.
    const pasteBefore = tally();
    await ui.paste("in-flight 雪");
    await ui.select(A, false);
    await delay(1500);
    await ui.select(B);
    await ui.openTerminal(B);
    await delay(1000);
    const pasteAfter = tally();
    log("paste-at-switch", { before: pasteBefore, after: pasteAfter, capture: workerCapture() });
    assert.ok(pasteAfter.B.pastes - pasteBefore.B.pastes <= 1);
    assert.equal(pasteAfter.A.pastes, pasteBefore.A.pastes);

    // Reconnect: paste once, stop the private owner, restart it and reattach.
    await ui.select(A);
    await ui.openTerminal(A);
    await ui.paste("once 雪");
    await ui.shows("PASTE once 雪");
    const reconnectBefore = tally();
    await restartOwner(() => ui.afterOwnerLoss());
    log("after-owner-restart", { displayed: await ui.displayed() });
    const reopened = await ui.openTerminal(A).catch(async error => ({ error: error.message }));
    await ui.type("x");
    await ui.shows("ECHO 1", 10000);
    await delay(1000);
    const reconnectAfter = tally();
    log("reconnect", { reopened, foreground: foreground(ui.pid), before: reconnectBefore, after: reconnectAfter, capture: workerCapture() });
    assert.equal(reconnectAfter.A.pastes, reconnectBefore.A.pastes, "paste replayed after reconnect");
    assert.equal(reconnectAfter.A.x, reconnectBefore.A.x + 1);
    assert.equal(reconnectAfter.B.events, reconnectBefore.B.events);

    // Memory trend over twenty further A ↔ B cycles.
    for (let n = 0; n < soakCycles; n++) { await ui.select(B); await ui.select(A); }
    memory(ui.pid, "after-20-cycles");

    // Focus specification: Shift+Tab to controls, Chat removes input.
    await ui.openTerminal(A);
    log("shift-tab", { focus: await ui.shiftTab(), foreground: foreground(ui.pid) });
    log("chat-switch", await ui.chat());
    await ui.snap("chat");
    await idle(ui.pid, "chat-idle");
    memory(ui.pid, "end");
    log("final", { ledgerOffsets: { A: ledger(A).length, B: ledger(B).length }, ledgers: tally(), attaches: attaches().length, sizes: { A: size(A), B: size(B) } });
  } finally {
    await ui.close();
    writeFileSync(join(out, `${client}-receipts.json`), JSON.stringify(receipts, null, 2));
  }
}

await (client === "remote" ? remote() : decision());
