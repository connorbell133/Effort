// Native Mac rehearsal. Source the disposable stage's env.sh before running.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const [choice, evidence] = process.argv.slice(2);
assert.ok(["rune", "electron", "switch"].includes(choice) && evidence, "Pass rune|electron|switch and an evidence directory");
const { RUNE_TERMINAL_EFFORT: effort, RUNE_TERMINAL_SESSION: session, RUNE_TERMINAL_BLOCK: block } = process.env;
assert.ok(/^Rune357-/.test(effort) && /^session:/.test(session) && /^block:/.test(block));
assert.match(realpathSync(process.env.REX_EFFORT_STATE), /^\/private\/tmp\/eft357\.[^/]+\/state$/);
mkdirSync(evidence, { recursive: true });
const out = resolve(evidence);
const root = fileURLToPath(new URL("../../../", import.meta.url));
const record = process.env.RUNE_TERMINAL_RECORD === "1";
const log = (event, fields = {}) => console.log(JSON.stringify({ client: choice, block, session, event, ...fields }));
const exact = (purpose, worker = block) => `${purpose}:local:${session}:${worker}`;
const alternate = process.env.RUNE_TERMINAL_ALT_BLOCK;
if (choice === "switch") {
  assert.match(alternate, /^block:/);
  assert.notEqual(alternate, block);
  assert.equal(process.env.RUNE_TERMINAL_ALT_SESSION, session);
  assert.equal(process.env.RUNE_TERMINAL_ALT_EFFORT, effort);
}
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];

function sample(pid) {
  const rows = execFileSync("ps", ["-ax", "-o", "pid=,ppid=,rss=,%cpu="], { encoding: "utf8" }).trim()
    .split("\n").map(row => row.trim().split(/\s+/).map(Number));
  const descendant = pid => rows.filter(row => row[1] === pid).flatMap(row => [row, ...descendant(row[0])]);
  const all = [...rows.filter(row => row[0] === pid), ...descendant(pid)];
  return { rssKiB: all.reduce((total, row) => total + row[2], 0), cpuPct: all.reduce((total, row) => total + row[3], 0), processes: all.length };
}

async function idle(pid) {
  const readings = [];
  for (let n = 0; n < 5; n++) { await delay(1000); readings.push(sample(pid)); }
  log("idle-ps-samples", { readings });
}

async function rune() {
  const app = spawn(process.env.RUNE_TERMINAL_BINARY ?? join(root, "rune/target/debug/examples/rex-terminal"),
    ["--inspect-socket", "stdin"], { cwd: out, env: { ...process.env, RUNE_TERMINAL_RESTORE: "1" }, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: app.stdout });
  const requests = new Map();
  let next = 0;
  lines.on("line", line => {
    try { const reply = JSON.parse(line); requests.get(reply.id)?.(reply); } catch { /* Rune diagnostics */ }
  });
  const rpc = (method, params = {}) => new Promise((done, fail) => {
    const id = ++next;
    const stop = setTimeout(() => { requests.delete(id); fail(Error(`Rune ${method} timed out`)); }, 5000);
    requests.set(id, reply => {
      requests.delete(id);
      clearTimeout(stop);
      if (reply.error) fail(Error(`${method}: ${reply.error.message}`)); else done(reply.result);
    });
    app.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const tree = () => rpc("tree");
  const input = event => rpc("input", { event, awaitFrame: false });
  const key = (name, mods) => input({ type: "key", name, ...mods });
  const snap = name => rpc("snap", { path: join(out, `rune-${name}.png`) });
  const node = (state, name, worker) => flatten(state.tree.accessibility).find(item => item.key === exact(name, worker));
  const wait = async (purpose, accept) => {
    const deadline = performance.now() + 7000;
    let state;
    do {
      state = await tree();
      if (accept(state)) return state;
      if (choice === "switch") await key("F13");
      await delay(30);
    } while (performance.now() < deadline);
    writeFileSync(join(out, "rune-timeout-tree.json"), JSON.stringify(state, null, 2));
    throw Error(`Rune did not show ${purpose}`);
  };
  const line = text => wait(text, state => flatten(state.tree.accessibility).some(n => n.name?.includes(text)));
  const action = async (purpose, action, worker) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const state = await tree();
      const control = node(state, purpose, worker);
      assert.ok(control?.description && control.actions.includes(action), purpose);
      try {
        return await rpc("action", { revision: state.revision, key: control.key, action, awaitFrame: false });
      } catch (error) {
        if (choice !== "switch" || !error.message.includes("stale tree revision")) throw error;
        await key("F13");
        await delay(30);
      }
    }
    const state = await tree();
    const control = node(state, purpose, worker);
    assert.ok(action === "click" && control?.description && control.actions.includes(action), purpose);
    const [x, y, width, height] = state.tree.elements.find(e => e.key === control.key).rect;
    log("inspector-click", { control: control.key });
    return input({ type: "click", x: x + width / 2, y: y + height / 2 });
  };
  const focused = (state, name) => node(state, name)?.states?.includes("focused");
  const switching = async () => {
    // The extra proof controls add 44pt. Keep the established terminal viewport.
    await rpc("window.resize", { width: 562, height: 634, awaitFrame: false });
    const capture = worker => execFileSync("rex", ["--autostart=false", "block", "capture",
      "-s", session, "-b", worker, "--trim"], { encoding: "utf8", timeout: 3000 });
    const size = worker => JSON.parse(execFileSync("rex", ["--autostart=false", "block", "call",
      "-s", session, "-b", worker, "size"], { encoding: "utf8", timeout: 3000 }));
    for (const [step, worker, other, expected, previousEcho] of [
      ["a-first", block, alternate, "ECHO 1", "Ready"],
      ["b", alternate, block, "ECHO 1", "ECHO 1"],
      ["a-return", block, alternate, "ECHO 2", "ECHO 1"],
    ]) {
      const before = size(other);
      if (step !== "a-first") await action("terminal-worker", "click", worker);
      const state = await wait(`${step} fresh terminal`, current =>
        node(current, "terminal-worker", worker)?.states?.includes("selected") &&
        node(current, "terminal-input", worker));
      const selected = node(state, "terminal-worker", worker);
      assert.equal(selected.role, "tab");
      assert.equal(selected.name, worker === block ? "Worker A" : "Worker B");
      assert.equal(selected.description,
        `Switch to Rex worker ${worker} in ${session} on local. Releases any open attachment and opens a fresh snapshot if Terminal is selected.`);
      assert.deepEqual(selected.actions, ["click", "focus"]);
      assert.ok(node(state, "terminal-worker", other).states?.includes("unselected"));
      assert.ok(!node(state, "terminal-input", other));
      assert.ok(!node(state, "terminal-input", worker).states?.includes("focused"));
      if (step !== "a-first") assert.ok(selected.states?.includes("focused"));
      const surface = state.tree.elements.find(e => e.key === exact("terminal-surface", worker)).rect;
      const viewport = [surface[2], surface[3] - 32];
      assert.deepEqual(viewport, [546, 498]);
      writeFileSync(join(out, `${step}-restored-tree.json`), JSON.stringify(state, null, 2));
      await action("terminal-toggle", "click", worker);
      const focusedState = await wait(`${step} input focus`, s =>
        node(s, "terminal-input", worker)?.states?.includes("focused"));
      writeFileSync(join(out, `${step}-focused-tree.json`), JSON.stringify(focusedState, null, 2));
      await key("x");
      await line(expected);
      assert.ok(capture(worker).includes(expected));
      assert.ok(capture(other).includes(previousEcho));
      await snap(step);
      await rpc("window.resize", { width: 650, height: 650, awaitFrame: false });
      const resized = await line("Grid 81x32");
      writeFileSync(join(out, `${step}-resized-tree.json`), JSON.stringify(resized, null, 2));
      const activeSize = size(worker);
      assert.deepEqual([activeSize.columns, activeSize.rows, activeSize.owner], [81, 32, null]);
      const after = size(other);
      assert.deepEqual([after.columns, after.rows, after.owner], [before.columns, before.rows, before.owner]);
      log("switch-receipt", { step, worker, viewport, activeSize, inactiveSize: after });
      await rpc("window.resize", { width: 562, height: 634, awaitFrame: false });
      await line("Grid 69x31");
    }
    await action("terminal-chat", "click");
    await wait("both terminal inputs closed", s =>
      !node(s, "terminal-input", block) && !node(s, "terminal-input", alternate));
  };
  try {
    await rpc("hello");
    if (record) await rpc("record.start", { path: join(out, "rune.mp4"), fps: 24, maxDuration: 45 });
    if (choice === "switch") { await switching(); return; }
    let state = await line("Rex full-screen fixture");
    assert.ok(!focused(state, "terminal-input"));
    log("restored-without-focus");
    await action("terminal-toggle", "click");
    state = await wait("focused local terminal", s => focused(s, "terminal-input"));
    const viewport = state.tree.elements.find(e => e.key === exact("terminal-input")).rect;
    log("focused", { viewport });
    await line("Copy target: Rune 雪 café");
    await snap("full-screen");
    await key("f");
    await line("Ready");
    if (!record) await idle(app.pid);
    const began = performance.now();
    await key("x");
    await line("ECHO 1");
    log("input-to-observed-echo", { ms: performance.now() - began });
    await rpc("input", { awaitFrame: false, events: [{ clipboard: "paste 雪\nnext" }, { type: "key", name: "v", cmd: true }] });
    await line("PASTE paste 雪|next");
    log("paste");
    await key("c", { ctrl: true });
    await line("INTERRUPT");
    log("ctrl-c");
    const [x, y, width, height] = viewport;
    await input({ type: "drag", x: x + 2, y: y + 24, dx: 220, dy: 0, dur: 0.25 });
    await key("c", { cmd: true });
    await snap("selection");
    log("selection-dispatched", { clipboard: execFileSync("pbpaste", { encoding: "utf8" }).includes("Copy target: Rune") });
    await rpc("window.resize", { width: 800, height: 510, awaitFrame: false });
    await line("Grid 100x26");
    log("resize", { from: [width, height] });
    await key("q");
    await line("History tail");
    const tick = performance.now();
    await input({ type: "wheel", key: exact("terminal-input"), dy: -1000 });
    await line("History 080");
    log("history-visible", { ms: performance.now() - tick });
    await snap("history");
    await key("f");
    await key("Tab", { shift: true });
    await wait("focus returned to controls", s => focused(s, "terminal-toggle"));
    await action("terminal-chat", "click");
    await wait("closed grid", s => !node(s, "terminal-input"));
    log("chat-switch");
  } finally {
    // Quit this exact prototype process even when a stage failed.
    const stopped = once(app, "exit");
    if (app.exitCode === null && app.signalCode === null) {
      if (record) await rpc("record.stop").catch(error => log("record-stop-error", { message: error.message }));
      await rpc("quit").catch(() => app.kill());
      await Promise.race([stopped, delay(1200).then(() => { if (app.exitCode === null) app.kill(); })]);
    }
    lines.close();
  }
}

async function electron() {
  const desktop = join(root, "apps/desktop");
  const require = createRequire(join(desktop, "package.json"));
  const { _electron } = require("playwright-core");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise(done => server.close(done));
  const app = await _electron.launch({ executablePath: process.env.RUNE_TERMINAL_ELECTRON ?? require("electron"),
    args: [desktop], env: { ...process.env, REX_EFFORT_HTTP_PORT: String(port), REX_EFFORT_USER_DATA: join(dirname(process.env.REX_EFFORT_STATE), "electron") },
    ...(record ? { recordVideo: { dir: out } } : {}), timeout: 12000 });
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ colorScheme: "dark" });
    const window = await app.browserWindow(page);
    await window.evaluate(win => win.setContentSize(1216, 600));
    const route = `#/local/${effort}/${encodeURIComponent(block)}`;
    const navigate = hash => page.evaluate(hash => { location.hash = hash; }, hash);
    await navigate(route);
    const toggle = page.locator("[data-terminal-toggle]");
    const chat = page.locator('[aria-label="Conversation view"]').getByRole("button", { name: "Chat", exact: true });
    await toggle.waitFor({ timeout: 7000 });
    const pane = page.locator("[data-terminal-block]");
    const iframe = page.frameLocator("[data-terminal-block] iframe");
    const ready = () => page.locator("[data-terminal-block] iframe[data-painted]").waitFor({ timeout: 10000 });
    const text = string => iframe.getByText(string, { exact: false }).first().waitFor({ state: "attached", timeout: 6000 });
    const snap = name => pane.screenshot({ path: join(out, `electron-${name}.png`), timeout: 5000 });
    await toggle.click();
    await ready();
    await text("Rex full-screen fixture");
    assert.equal(await pane.getAttribute("data-attached-block"), block);
    assert.equal(await pane.getAttribute("data-session"), session);
    assert.ok(await page.evaluate(() => document.activeElement.tagName === "IFRAME"));
    // Effort remembers the Terminal view within this renderer. Revisiting the worker is a warm restore.
    await navigate("#/");
    await pane.waitFor({ state: "detached", timeout: 5000 });
    await navigate(route);
    await ready();
    assert.ok(await page.evaluate(() => document.activeElement.tagName !== "IFRAME"));
    log("restored-without-focus");
    await toggle.click();
    await text("Copy target: Rune 雪 café");
    const viewport = await pane.boundingBox();
    log("focused", { viewport, grid: await pane.getAttribute("data-grid") });
    await snap("full-screen");
    await page.keyboard.press("KeyF");
    await text("Ready");
    if (!record) await idle(app.process().pid);
    const began = performance.now();
    await page.keyboard.press("KeyX");
    await text("ECHO 1");
    log("input-to-observed-echo", { ms: performance.now() - began });
    await iframe.locator("body").evaluate(body => {
      const doc = body.ownerDocument;
      const data = new doc.defaultView.DataTransfer();
      data.setData("text/plain", "paste 雪\nnext");
      doc.activeElement.dispatchEvent(new doc.defaultView.ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    });
    await text("PASTE paste 雪|next");
    log("paste");
    await page.keyboard.press("Control+KeyC");
    await text("INTERRUPT");
    log("ctrl-c");
    const { x, y } = await page.locator("[data-terminal-block] iframe").boundingBox();
    await page.mouse.move(x + 2, y + 24);
    await page.mouse.down();
    await page.mouse.move(x + 220, y + 24, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.press("Meta+KeyC");
    await snap("selection");
    log("selection-dispatched", { clipboard: execFileSync("pbpaste", { encoding: "utf8" }).includes("Copy target: Rune") });
    const before = await pane.getAttribute("data-grid");
    await window.evaluate(win => win.setContentSize(1056, 510));
    await page.waitForFunction(previous => document.querySelector("[data-terminal-block]")?.dataset.grid !== previous, before);
    await ready();
    log("resize", { before, after: await pane.getAttribute("data-grid") });
    await page.keyboard.press("KeyQ");
    await text("History tail");
    const tick = performance.now();
    await page.mouse.wheel(0, -1000);
    await text("History 080");
    log("history-visible", { ms: performance.now() - tick });
    await snap("history");
    await page.keyboard.press("KeyF");
    await page.keyboard.press("Shift+Tab");
    assert.ok(await toggle.evaluate(el => document.activeElement === el));
    await chat.click();
    await pane.waitFor({ state: "detached" });
    log("chat-switch");
  } finally { await app.close(); }
}

await (choice === "electron" ? electron() : rune());
