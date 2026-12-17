// EFT-377: the packaged Rune preview's Worker view terminal on a two-worker stage (stage.sh), driven by
// accessibility ID through the inspector. A test copy of the preview, its bundled helper run by an Effort
// app's runtime, reaches the stage's private owner. Hold the shared Mac slot first.
//
//   stage=$(RUNE_TERMINAL_STAGE_TWO_WORKERS=1 bash rune/scripts/terminal/stage.sh "$PWD/engine/node/dist/bin/rex-effort-engine")
//   source "$stage/env.sh"
//   RUNE_PACKAGED_APP="/abs/Effort Rune EFT377.app" RUNE_PACKAGED_APPS=/abs/folder-with-Effort.app \
//     [RUNE_PACKAGED_AX=/abs/ax-controls] node rune/scripts/terminal/packaged.mjs "$stage/packaged"
//   bash "$stage/cleanup.sh"
//
// Sequence: Worker A's toggle → Terminal (focus, echo) → output burst → focused resize → a paste through the
// system pasteboard (saved first and restored after, compared by digest) → Worker B, then B's Terminal →
// the same private owner stopped (host unavailable, grid and helper retired) and restarted → an explicit
// Reconnect to exactly B with nothing replayed → Chat back to B's draft. A real owner restart: the
// synthetic relay loss is `src/terminal/tests.rs`. Which worker received input is read from each
// worker's own ledger, Rex's size call and the owner's terminal.attach journal, never from Rune's tree.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const env = process.env;
const out = process.argv[2];
assert.ok(out, "Pass an evidence folder");
mkdirSync(out, { recursive: true, mode: 0o700 });
const { RUNE_TERMINAL_EFFORT: effort, RUNE_TERMINAL_SESSION: session, RUNE_TERMINAL_BLOCK: A, RUNE_TERMINAL_ALT_BLOCK: B,
  RUNE_PACKAGED_APP: app, RUNE_PACKAGED_APPS: apps, REX_EFFORT_STATE: state } = env;
assert.ok(effort && session && A && B && app && apps && state, "Source a two-worker stage and name the app");
const stage = join(state, "..");
const pasteboard = fileURLToPath(new URL("pasteboard.js", import.meta.url));
const started = performance.now();
const log = (event, fields = {}) => {
  const line = JSON.stringify({ t: +((performance.now() - started) / 1000).toFixed(2), event, ...fields });
  console.log(line);
  writeFileSync(join(out, "packaged.jsonl"), line + "\n", { flag: "a" });
};
const part = id => id.replace(/%/g, "%25").replace(/:/g, "%3A").replace(/\//g, "%2F");
const key = (purpose, worker) => `${purpose}:local:${part(effort)}:${part(worker)}`;
const label = worker => (worker === A ? "A" : "B");
const ledger = worker => {
  const file = join(stage, `ledger-${worker === A ? env.RUNE_TERMINAL_NAME : env.RUNE_TERMINAL_ALT_NAME}.jsonl`);
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
};
const ledgers = () => ({ A: ledger(A).length, B: ledger(B).length });
const attaches = () => (existsSync(env.RUNE_TERMINAL_LOG) ? readFileSync(env.RUNE_TERMINAL_LOG, "utf8") : "")
  .split("\n").filter(l => l.includes('"terminal.attach"')).map(l => JSON.parse(l).params ?? JSON.parse(l));
const rex = (...args) => execFileSync("rex", ["--autostart=false", ...args], { encoding: "utf8" });
const size = worker => { const s = JSON.parse(rex("block", "call", "-s", session, "-b", worker, "size")); return [s.columns, s.rows]; };
const board = (verb, file) => JSON.parse(execFileSync("osascript", ["-l", "JavaScript", pasteboard, verb, ...(file ? [file] : [])], { encoding: "utf8" }));

// ---- The packaged app, through its inspector.
const binary = join(app, "Contents/MacOS/effort-rune");
const child = spawn(binary, ["--inspect-socket", "stdin", "--size", "1280x800", "--theme", "dark"], {
  env: { ...env, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: join(stage, "rune-state"), EFFORT_RUNE_APPS: apps,
    EFFORT_RUNE_LINK: `/local/${encodeURIComponent(effort)}/${encodeURIComponent(A)}` },
  stdio: ["pipe", "pipe", "pipe"],
});
child.stderr.on("data", d => writeFileSync(join(out, "rune.log"), d, { flag: "a" }));
const pending = new Map();
let next = 0;
createInterface({ input: child.stdout }).on("line", line => { try { const r = JSON.parse(line); pending.get(r.id)?.(r); } catch { /* diagnostics */ } });
const rpc = (method, params = {}) => new Promise((done, fail) => {
  const id = ++next;
  const stop = setTimeout(() => { pending.delete(id); fail(Error(`${method} timed out`)); }, 10000);
  pending.set(id, r => { pending.delete(id); clearTimeout(stop); r.error ? fail(Error(`${method}: ${r.error.message}`)) : done(r.result); });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
});
const flatten = n => [n, ...(n.children ?? []).flatMap(flatten)];
// A background window's tree is as of its last frame; F13 is a neutral key that draws one and reaches no worker.
const tree = async () => { await rpc("input", { event: { type: "key", name: "F13" }, awaitFrame: true }); const t = await rpc("tree"); return { ...t, nodes: flatten(t.tree.accessibility) }; };
const node = async k => (await tree()).nodes.find(n => n.key === k);
const until = async (what, accept, ms = 20000) => {
  const deadline = performance.now() + ms;
  for (;;) {
    const t = await tree();
    const found = accept(t);
    if (found) return found;
    if (performance.now() > deadline) { writeFileSync(join(out, `timeout-${what.replace(/\W+/g, "-")}.json`), JSON.stringify(t.tree)); throw Error(`never saw ${what}`); }
    await delay(100);
  }
};
const find = (t, k) => t.nodes.find(n => n.key === k);
const focused = t => t.nodes.find(n => n.states?.includes("focused"))?.key ?? null;
const press = async k => {
  for (let attempt = 0; attempt < 8; attempt++) {
    const t = await until(k, t => find(t, k) && t);
    try { return await rpc("action", { revision: t.revision, key: k, action: "click", awaitFrame: true }); }
    catch (error) { if (!error.message.includes("stale tree revision")) throw error; await delay(80); }
  }
  throw Error(`${k} stayed stale`);
};
const keys = async (names, mods = {}) => { for (const name of names) await rpc("input", { event: { type: "key", name, ...mods }, awaitFrame: true }); };
const control = n => n && { key: n.key, role: n.role, name: n.name, description: n.description ?? null, states: n.states ?? [], actions: n.actions ?? [] };
const receipt = async (step, workers = [A, B]) => {
  const t = await tree();
  const ids = workers.flatMap(w => ["conversation-view", "terminal-chat", "terminal", "terminal-surface", "terminal-status", "terminal-input", "terminal-reconnect", "composer"].map(p => key(p, w)));
  const controls = ids.map(k => control(find(t, k))).filter(Boolean);
  const all = t.nodes.map(n => n.key).filter(Boolean);
  log("receipt", { step, focus: focused(t), controls, duplicateKeys: [...new Set(all.filter((k, i) => all.indexOf(k) !== i))], ledgers: ledgers(), attaches: attaches().length });
  await rpc("snap", { path: join(out, `rune-${step}.png`) });
  writeFileSync(join(out, `rune-${step}-tree.json`), JSON.stringify(t.tree));
  return t;
};
// One native accessibility read, through the trusted collector, with Rune briefly in front and the
// app that was in front given focus back. Only once the checks before it have passed.
const frontmost = pid => execFileSync("osascript", ["-e",
  `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`]);
const frontPid = () => Number(execFileSync("osascript", ["-e",
  'tell application "System Events" to get unix id of first process whose frontmost is true'], { encoding: "utf8" }).trim());
const axSnapshot = async (step, ids) => {
  if (!env.RUNE_PACKAGED_AX) return log("ax-skipped", { step });
  const before = frontPid();
  let ax, front;
  // A window in the back shows AppKit only its frame: Rune comes forward, retried while the tree warms.
  for (let attempt = 0; attempt < 6; attempt++) {
    frontmost(child.pid);
    await delay(attempt ? 700 : 400);
    front = frontPid();
    try { ax = execFileSync(env.RUNE_PACKAGED_AX, [String(child.pid), ...ids], { encoding: "utf8", timeout: 15000 }); }
    catch (error) { ax = JSON.stringify({ code: error.status ?? -1, stdout: String(error.stdout ?? ""), stderr: String(error.stderr ?? "") }); }
    try { if (JSON.parse(ax).controls?.length === ids.length) break; } catch { /* the collector's error */ }
  }
  log("ax-front", { front, rune: child.pid, before });
  if (before && before !== child.pid) { try { frontmost(before); } catch { /* it may have quit */ } }
  writeFileSync(join(out, `ax-${step}.json`), ax);
  log("ax", { step, pid: child.pid, binary, ids, file: join(out, `ax-${step}.json`) });
};
// The bundled helper processes attached to a worker, by their exact argv.
const helpers = worker => execFileSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" }).split("\n")
  .filter(row => row.includes(`Resources/terminal/bridge.mjs local ${effort}  ${worker} `)).map(row => Number(row.trim().split(/\s+/)[0]));
const rows = (t, worker) => t.nodes.filter(n => n.key?.startsWith(`terminal-row-`) && n.key.endsWith(key("", worker))).map(n => n.name);

const saved = join(stage, "pasteboard.json");
let restoreBoard = null;
try {
  await rpc("hello");
  log("rune", { pid: child.pid, binary, app });
  await rpc("record.start", { path: join(out, "rune.mp4"), fps: 24, maxDuration: 300 });

  // 1. Worker A opens in Chat with its toggle; its Terminal control is enabled and says what it does.
  await until("A's toggle", t => find(t, key("terminal", A)));
  const draftA = "Draft for A stays while its terminal is open";
  await rpc("input", { event: { focus_key: key("composer", A) }, awaitFrame: true });
  await rpc("input", { event: { type: "type", text: draftA, every: 0.005 }, awaitFrame: true });
  let t = await receipt("1-chat-a");
  assert.ok(find(t, key("terminal", A)).actions.includes("click"), "Terminal is enabled");
  assert.equal(attaches().length, 0, "nothing attached before Terminal");

  // 2. Terminal attaches to exactly A and takes focus; an echo reaches A's ledger only.
  const before = ledgers();
  await press(key("terminal", A));
  t = await until("A's focused grid", t => find(t, key("terminal-input", A))?.states?.includes("focused") && t);
  const attachA = attaches().at(-1);
  log("attach", { worker: "A", params: attachA });
  assert.equal(attachA.block, A);
  assert.equal(attachA.effort, effort);
  await keys(["x"]);
  await until("A's echo", t => rows(t, A).some(r => /ECHO 1/.test(r)));
  assert.deepEqual(ledgers(), { A: before.A + 1, B: before.B }, "echo reached A only");
  await receipt("2-terminal-a");

  // 3. Output: a 2,000-line burst drains to its marker.
  await keys(["b"]);
  await until("A's burst", t => rows(t, A).some(r => /BURST DONE 1/.test(r)), 60000);
  log("output", { worker: "A", burst: 2000 });

  // 4. Focused resize: A's Rex grid follows the window; B's does not move.
  const sizes = { A: size(A), B: size(B) };
  await rpc("window.resize", { width: 1440, height: 900, awaitFrame: true });
  const deadline = performance.now() + 15000;
  while (JSON.stringify(size(A)) === JSON.stringify(sizes.A) && performance.now() < deadline) { await tree(); await delay(150); }
  log("resize", { before: sizes, after: { A: size(A), B: size(B) } });
  assert.notDeepEqual(size(A), sizes.A, "A's grid followed the window");
  assert.deepEqual(size(B), sizes.B, "B's grid did not move");
  await receipt("4-resized-a");

  // 5. Paste through the system pasteboard, which is saved first and put back after.
  const original = board("save", saved);
  restoreBoard = () => board("restore", saved);
  execFileSync("pbcopy", { input: "EFT377 paste for A" });
  const ledgerBefore = ledgers();
  await keys(["v"], { cmd: true });
  await until("A's paste", t => rows(t, A).some(r => /PASTE EFT377 paste for A/.test(r)));
  const restored = restoreBoard();
  restoreBoard = null;
  log("pasteboard", { before: original, restored, same: JSON.stringify(original) === JSON.stringify(restored) });
  assert.deepEqual(restored, original, "the pasteboard is exactly as it was");
  assert.deepEqual(ledgers(), { A: ledgerBefore.A + 1, B: ledgerBefore.B }, "the paste reached A only");
  await receipt("5-pasted-a");

  // 6. Worker B: A's attachment retires, B opens in Chat and nothing is attached or typed there.
  const attachCount = attaches().length;
  await press(key("worker", B));
  t = await until("B in chat", t => find(t, key("composer", B)) && t);
  assert.equal(attaches().length, attachCount, "opening B attached nothing");
  const draftB = "Draft for B, back after Chat";
  await rpc("input", { event: { focus_key: key("composer", B) }, awaitFrame: true });
  await rpc("input", { event: { type: "type", text: draftB, every: 0.005 }, awaitFrame: true });
  const quiet = ledgers();
  await receipt("6-chat-b");
  await press(key("terminal", B));
  t = await until("B's focused grid", t => find(t, key("terminal-input", B))?.states?.includes("focused") && t);
  assert.equal(attaches().at(-1).block, B);
  await keys(["x"]);
  await until("B's echo", t => rows(t, B).some(r => /ECHO 1/.test(r)));
  assert.deepEqual(ledgers(), { A: quiet.A, B: quiet.B + 1 }, "the switch sent A nothing and B one key");
  await receipt("6-terminal-b");

  // 7. The same private owner stops: the window shows the host as unavailable, B's grid and helper
  // are gone and nothing reaches either worker. It restarts: B shows why it ended and Reconnect, and
  // nothing attaches until Reconnect is pressed; then B, exactly, attaches afresh and nothing is replayed.
  const pidFile = join(stage, "owner.pid");
  const socket = join(state, "serve.sock");
  const owner = Number(readFileSync(pidFile, "utf8"));
  assert.deepEqual([...new Set(execFileSync("lsof", ["-t", socket], { encoding: "utf8" }).trim().split("\n").map(Number))], [owner]);
  const helpersB = helpers(B);
  assert.equal(helpersB.length, 1, "one helper for B");
  const atLoss = { ledgers: ledgers(), attaches: attaches().length };
  process.kill(owner);
  t = await until("the lost host", t => t.nodes.some(n => n.key === "conversation-status" && n.name === "host-unavailable") && t, 30000);
  for (let n = 0; n < 100 && helpers(B).length; n++) await delay(100);
  log("owner-lost", { ownerPid: owner, input: !!find(t, key("terminal-input", B)), helpers: helpers(B), retiredHelper: helpersB[0] });
  assert.equal(find(t, key("terminal-input", B)), undefined, "B's grid is gone while the host is down");
  assert.deepEqual(helpers(B), [], "B's helper was retired");
  await receipt("7-host-unavailable");
  const restarted = spawn(env.REX_EFFORT_ENGINE_EXECUTABLE, ["serve", "--daemon"], { detached: true, stdio: "ignore", env });
  restarted.unref();
  for (let n = 0; n < 100 && !existsSync(socket); n++) await delay(150);
  const ownerAgain = Number(execFileSync("lsof", ["-t", socket], { encoding: "utf8" }).trim().split("\n")[0]);
  writeFileSync(pidFile, `${ownerAgain}\n`);
  t = await until("Reconnect", t => find(t, key("terminal-reconnect", B))?.actions?.includes("click") && t, 60000);
  await delay(1500);
  t = await tree();
  log("owner-restarted", { stoppedPid: owner, ownerPid: ownerAgain, status: find(t, key("terminal-status", B))?.name,
    input: !!find(t, key("terminal-input", B)), attaches: attaches().length, ledgers: ledgers() });
  assert.equal(find(t, key("terminal-input", B)), undefined, "nothing attached by itself");
  assert.equal(attaches().length, atLoss.attaches, "nothing attached by itself");
  assert.deepEqual(ledgers(), atLoss.ledgers, "nothing reached a worker while the owner was away");
  await receipt("7-reconnect-offered-b");
  await press(key("terminal-reconnect", B));
  t = await until("B reattached", t => find(t, key("terminal-input", B))?.states?.includes("focused") && t, 30000);
  const reattach = attaches().at(-1);
  log("reattach", { params: reattach, helpers: helpers(B), ledgers: ledgers() });
  assert.equal(attaches().length, atLoss.attaches + 1);
  assert.equal(reattach.block, B);
  assert.equal(reattach.effort, effort);
  assert.equal(helpers(B).length, 1);
  assert.notEqual(helpers(B)[0], helpersB[0]);
  await delay(1000);
  assert.deepEqual(ledgers(), atLoss.ledgers, "reconnecting replayed nothing");
  await keys(["x"]);
  await until("B's second echo", t => rows(t, B).some(r => /ECHO 2/.test(r)));
  assert.deepEqual(ledgers(), { A: atLoss.ledgers.A, B: atLoss.ledgers.B + 1 });
  t = await receipt("7-reconnected-b");
  await axSnapshot("7-reconnected-b", ["terminal-chat", "terminal", "terminal-input", "terminal-status", "terminal-surface"].map(p => key(p, B)));

  // 8. Chat returns the caret to B's own draft.
  await press(key("terminal-chat", B));
  t = await until("B's draft", t => find(t, key("composer", B))?.states?.includes("focused") && t);
  assert.equal(find(t, key("composer", B)).value, draftB);
  await receipt("8-chat-b");
  log("done", { ledgers: ledgers(), attaches: attaches().map(a => a.block) });
} finally {
  if (restoreBoard) log("pasteboard-restored-on-failure", restoreBoard());
  await rpc("record.stop").catch(e => log("record-stop", { message: e.message }));
  await rpc("quit", { confirm: true }).catch(e => log("quit", { message: e.message }));
  for (let n = 0; n < 50 && child.exitCode === null && child.signalCode === null; n++) await delay(100);
  if (child.exitCode === null && child.signalCode === null) child.kill();
  log("exit", { code: child.exitCode, signal: child.signalCode });
}
