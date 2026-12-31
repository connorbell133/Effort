// The EFT-368 paired dogfood and rollback rehearsal on one private engine (stage.sh). In order:
// a disposable Electron opens the work and leaves a draft, then quits; the Rune preview opens the same work
// and keeps its own draft while a browser signs in to the stage's gateway; the owner is stopped and started
// again under both; Rune quits and opens again; then Electron opens again on the same owner and profile,
// finds the open question and the checkouts, and answers the question. Each client's draft for B is read
// back after selection, restart and relaunch and logged, not asserted: the renderer keeps a worker's draft
// only while its composer is mounted (it saves Team Lead drafts alone). Receipts before and after
// name the host, session, workers, owner PID, Inbox and checkouts. Source the stage's env.sh, then:
//
//   DOGFOOD_RUNE="/abs/Effort Rune EFT368.app" DOGFOOD_PLAYWRIGHT=/abs/dir-with-playwright-core \
//     DOGFOOD_CDP_PORT=N DOGFOOD_BRIDGE_PORT=N [DOGFOOD_AX=/abs/ax-proxy] [DOGFOOD_RECEIPT=/abs/receipt.json] \
//     node scripts/dogfood/pair.mjs
//
// DOGFOOD_TERMINAL=1 adds the live Terminal leg (EFT-377 and later): attach to exactly B with one bundled helper on
// the stage's own Effort.app runtime, type one line, switch away and back, measure C's offer, the owner restart retires
// the helper and only Reconnect attaches again, then Chat returns to B's draft; no helper is left after each quit.
// DOGFOOD_FINAL=1 (with DOGFOOD_TERMINAL=1) requires an actual A/B/A-style attachment switch, asserts the
// current draft-lifetime contract, and sends one distinct message to B before Electron answers A on rollback.
// DOGFOOD_REVISION=COMMIT requires Settings, About to name that commit as the preview's, and as the engine's too.
// DOGFOOD_ONLY=browser runs only the windowless browser leg (no Mac slot needed). Everything else opens
// windows: hold the shared Mac slot. Evidence goes to $DOGFOOD_STAGE/evidence. Without ffmpeg there are no videos
// of the two windows, only their pictures; DOGFOOD_FINAL=1 requires it.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const env0 = process.env;
const { DOGFOOD_STAGE: stage, DOGFOOD_EFFORT: effort, DOGFOOD_SESSION: session, DOGFOOD_BLOCKS: blockList,
  DOGFOOD_GATEWAY_PORT: gatewayPort, DOGFOOD_ELECTRON: electronApp, DOGFOOD_RUNE: runeApp, DOGFOOD_AX: ax,
  DOGFOOD_RECEIPT: receiptPath, DOGFOOD_ONLY: only } = env0;
// DOGFOOD_TERMINAL=1: the preview has the live Terminal (EFT-377), and the Terminal leg is required.
const terminalLeg = env0.DOGFOOD_TERMINAL === "1";
const finalLeg = env0.DOGFOOD_FINAL === "1";
assert.ok(!finalLeg || (terminalLeg && !only), "final regression requires the full Terminal pair");
assert.ok(!finalLeg || receiptPath || ax, "final regression requires a native accessibility collector");
let electronC = null;
assert.match(stage ?? "", /^\/private\/tmp\/eft368\.[^/]+$/);
const [A, B, C] = blockList.split(" ");
const cdpPort = Number(env0.DOGFOOD_CDP_PORT), bridgePort = Number(env0.DOGFOOD_BRIDGE_PORT);
for (const p of [Number(gatewayPort), ...(only === "browser" ? [] : [cdpPort, bridgePort])]) assert.ok(p > 1024 && p !== 5199, `port ${p}`);
if (finalLeg) execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); // the final evidence includes both videos
const out = join(stage, "evidence");
mkdirSync(join(out, "receipts"), { recursive: true });
const started = performance.now();
const log = (event, fields = {}) => {
  const line = JSON.stringify({ t: +((performance.now() - started) / 1000).toFixed(2), at: new Date().toISOString(), event, ...fields });
  console.log(line);
  writeFileSync(join(out, "pair.jsonl"), line + "\n", { flag: "a" });
};
const until = async (what, read, ms = 40000) => {
  const deadline = performance.now() + ms;
  let last;
  for (;;) {
    try { last = await read(); } catch (error) { last = undefined; if (performance.now() >= deadline) throw error; }
    if (last) return last;
    assert.ok(performance.now() < deadline, `never saw ${what}`);
    await delay(200);
  }
};
const sha = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const E_DRAFT = "Electron draft for B: keep this across the rollback";
const R_DRAFT = "Rune draft for B: keep this across the restart";
const ANSWER = "main";
const T_LINE = "typed into B through Rune's Terminal";
const SEND_LINE = "sent to B through Rune's composer";
const QUESTION = "Which branch should the fix land on?";

// ---- The owner, read directly: the receipts' source of truth.
const ownerPid = () => { try { return execFileSync("lsof", ["-t", join(env0.REX_EFFORT_STATE, "serve.sock")], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
const boardAs = extra => new Promise(done => {
  const sock = createConnection(join(env0.REX_EFFORT_STATE, "serve.sock"));
  let buffer = "";
  const finish = value => { sock.destroy(); done(value); };
  sock.on("error", () => finish(null));
  sock.setTimeout(4000, () => finish(null));
  sock.on("data", data => {
    buffer += data;
    const reply = buffer.split("\n").slice(0, -1).map(line => JSON.parse(line)).find(frame => frame.id === 1);
    if (reply) finish(reply.result ?? null);
  });
  sock.write(JSON.stringify({ version: 1, id: 1, op: "board", params: { effort }, ...extra }) + "\n");
});
// The released 0.1.4-rc.3 engine refuses a request that has an audience.
const board = async () => await boardAs({ audience: "app" }) ?? await boardAs({});
const lines = file => (existsSync(join(out, file)) ? readFileSync(join(out, file), "utf8").trim().split("\n").filter(Boolean) : []);
async function receipt(name, extra = {}) {
  const b = await board();
  const r = {
    name, at: new Date().toISOString(), machine: hostname(), host: b?.host ?? null, engine: b?.engine ?? null,
    effort, rexSession: session, ownerPid: ownerPid(), revision: b?.revision ?? null,
    workers: b?.blocks.map(({ id, name, role, state, status, checkout }) => ({ id, name, role, state, status, checkout })) ?? null,
    inbox: b?.inbox.map(({ id, kind, block, title, text }) => ({ id, kind, block, title, text })) ?? null,
    checkouts: b?.checkouts.map(({ path, kind, branch, writer, blocks, changes, orphan }) => ({ path, kind, branch, writer, blocks, changes, orphan })) ?? null,
    answersReceivedByA: lines("worker-a-answers.log"), linesTypedIntoB: lines("worker-b-input.log"),
    runeJournal: existsSync(join(stage, "rune-state/requests.json")) ? JSON.parse(readFileSync(join(stage, "rune-state/requests.json"), "utf8")) : null,
    ...extra,
  };
  writeFileSync(join(out, "receipts", `${name}.json`), JSON.stringify(r, null, 1));
  log("receipt", { name, ownerPid: r.ownerPid, workers: r.workers?.map(w => `${w.name}=${w.state || w.status || "-"}`), inbox: r.inbox?.map(i => i.title), answers: r.answersReceivedByA.length, typedIntoB: r.linesTypedIntoB.length });
  return r;
}
async function restartOwner(clients) {
  const before = ownerPid();
  assert.match(before ?? "", /^\d+$/);
  process.kill(Number(before), "SIGTERM");
  await until("the owner gone", () => !ownerPid(), 15000);
  log("owner-stopped", { pid: before });
  await clients.away?.();
  const after = execFileSync(join(stage, "start-owner.sh"), { encoding: "utf8" }).trim();
  log("owner-started", { pid: after, previous: before });
  await until("the owner's Board", async () => (await board())?.blocks?.length === 3, 30000);
  await clients.back?.();
  return { before, after };
}

const require = createRequire(join(env0.DOGFOOD_PLAYWRIGHT ?? "/nonexistent", "package.json"));
const { chromium } = require("playwright-core");

// ---- The browser on the stage's gateway: the remote access case.
async function openBrowser() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "dark", recordVideo: { dir: join(out, "browser-video"), size: { width: 1280, height: 800 } } });
  const page = await context.newPage();
  const base = `http://127.0.0.1:${gatewayPort}`;
  await until("the gateway", () => fetch(`${base}/bridge/info`).then(r => r.ok, () => false));
  await page.goto(`${base}/local/${encodeURIComponent(effort)}/${encodeURIComponent(A)}`);
  const password = page.locator('input[type="password"]');
  await password.waitFor({ timeout: 20000 });
  assert.equal((await fetch(`${base}/bridge`)).status, 401, "the gateway refuses a caller without the password");
  await password.fill(readFileSync(join(stage, "bridge-password"), "utf8").trim());
  await password.press("Enter");
  const snap = async name => {
    await page.screenshot({ path: join(out, `browser-${name}.png`) });
    writeFileSync(join(out, `browser-${name}-aria.yml`), await page.locator("body").ariaSnapshot().catch(e => String(e)));
  };
  const open = async block => { await page.goto(`${base}/local/${encodeURIComponent(effort)}/${encodeURIComponent(block)}`); };
  return { browser, context, page, snap, open, base };
}

// ---- The disposable Electron, driven over CDP; its window is recorded from CDP screencast frames.
async function openElectron(tag) {
  log("electron-binary", { app: electronApp, sha256: sha(join(electronApp, "Contents/MacOS/Effort")),
    asar: existsSync(join(electronApp, "Contents/Resources/app.asar")) ? sha(join(electronApp, "Contents/Resources/app.asar")) : null,
    mainJs: sha(join(electronApp, "Contents/Resources/app/out/main/index.js")) });
  const env = { ...env0, REX_EFFORT_USER_DATA: join(stage, "electron-profile"), REX_EFFORT_HTTP_PORT: String(bridgePort) };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(join(electronApp, "Contents/MacOS/Effort"), [`--remote-debugging-port=${cdpPort}`],
    { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const logFile = join(out, `electron-${tag}.log`);
  child.stdout.on("data", d => writeFileSync(logFile, d, { flag: "a" }));
  child.stderr.on("data", d => writeFileSync(logFile, d, { flag: "a" }));
  log("electron-started", { tag, pid: child.pid, profile: env.REX_EFFORT_USER_DATA, bridgePort });
  const browser = await until("Electron's CDP endpoint", () => chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`).catch(() => null), 40000);
  const page = await until("Electron's window", () => browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith("file:")), 40000);
  await page.waitForLoadState("domcontentloaded");
  const frames = join(out, `electron-${tag}-frames`);
  mkdirSync(frames, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  let n = 0;
  const stamps = [];
  cdp.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
    const file = `f${String(++n).padStart(5, "0")}.jpg`;
    writeFileSync(join(frames, file), Buffer.from(data, "base64"));
    stamps.push([file, metadata.timestamp]);
    await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: 1600, maxHeight: 1000 });
  const go = async route => { await page.evaluate(r => { location.hash = r; }, route); await delay(400); };
  const open = block => go(`#/local/${encodeURIComponent(effort)}/${encodeURIComponent(block)}`);
  const snap = async name => {
    await page.screenshot({ path: join(out, `electron-${tag}-${name}.png`) });
    writeFileSync(join(out, `electron-${tag}-${name}-aria.yml`), await page.locator("body").ariaSnapshot().catch(e => String(e)));
  };
  const quit = async () => {
    await cdp.send("Page.stopScreencast").catch(() => {});
    await browser.close().catch(() => {});
    process.kill(child.pid, "SIGTERM");
    await until("Electron quitting", () => child.exitCode !== null || child.signalCode !== null, 20000);
    // Each frame lasts until the next: the window's own pace, not a fixed rate.
    if (stamps.length > 1) {
      const list = stamps.map(([file, t], i) => `file '${file}'\nduration ${Math.max(0.01, ((stamps[i + 1]?.[1] ?? t + 1) - t)).toFixed(3)}`).join("\n");
      writeFileSync(join(frames, "list.txt"), `${list}\nfile '${stamps.at(-1)[0]}'\n`);
      try { execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(frames, "list.txt"), "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p", "-r", "24", join(out, `electron-${tag}.mp4`)]); }
      catch (error) { if (error.code !== "ENOENT") throw error; log("electron-video-skipped", { tag, why: "no ffmpeg" }); }
      rmSync(frames, { recursive: true, force: true });
    }
    log("electron-quit", { tag, pid: child.pid, exit: child.exitCode, signal: child.signalCode, frames: stamps.length });
  };
  return { child, page, go, open, snap, quit };
}

// ---- The Rune preview, a test bundle, driven through its inspector.
const part = id => id.replace(/%/g, "%25").replace(/:/g, "%3A").replace(/\//g, "%2F");
const target = id => `local:${part(effort)}:${part(id)}`;
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
async function openRune(tag) {
  const binary = join(runeApp, "Contents/MacOS/effort-rune");
  log("rune-binary", { app: runeApp, sha256: sha(binary), bundleId: execFileSync("plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", join(runeApp, "Contents/Info.plist")], { encoding: "utf8" }).trim() });
  const child = spawn(binary, ["--inspect-socket", "stdin", "--size", "1280x800", "--theme", "dark"], {
    env: { ...env0, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: join(stage, "rune-state"), EFFORT_RUNE_APPS: join(stage, "apps"),
      EFFORT_RUNE_LINK: `/local/${encodeURIComponent(effort)}/${encodeURIComponent(A)}` },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.on("data", d => writeFileSync(join(out, `rune-${tag}.log`), d, { flag: "a" }));
  child.stdin.on("error", () => {}); // a call after Rune exited fails by its own timeout, not by crashing the driver
  log("rune-started", { tag, pid: child.pid });
  const pending = new Map();
  let next = 0;
  createInterface({ input: child.stdout }).on("line", line => { try { const r = JSON.parse(line); pending.get(r.id)?.(r); } catch { /* diagnostics */ } });
  const rpc = (method, params = {}) => new Promise((done, fail) => {
    const id = ++next;
    const stop = setTimeout(() => { pending.delete(id); fail(Error(`${method} timed out`)); }, 10000);
    pending.set(id, r => { pending.delete(id); clearTimeout(stop); r.error ? fail(Error(`${method}: ${r.error.message}`)) : done(r.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  // A background window draws only when asked, and its tree is as of the last frame: draw one first.
  let frames = 0;
  const tree = async () => {
    const frame = join(stage, `frame-${tag}-${++frames}.png`); // snap never overwrites a file
    await rpc("snap", { path: frame });
    rmSync(frame, { force: true });
    const t = await rpc("tree");
    return { ...t, nodes: flatten(t.tree.accessibility) };
  };
  const node = async key => (await tree()).nodes.find(n => n.key === key);
  const press = async key => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const t = await until(key, async () => { const t = await tree(); return t.nodes.some(n => n.key === key) && t; });
      try { return await rpc("action", { revision: t.revision, key, action: "click", awaitFrame: true }); }
      catch (error) { if (!error.message.includes("stale tree revision")) throw error; await delay(80); }
    }
    // As scripts/terminal/inspector.mjs: a window that commits a frame between the read and the act is clicked instead.
    const rect = (await tree()).tree.elements.find(e => e.key === key)?.rect;
    if (!rect) throw Error(`${key} stayed stale`);
    return rpc("input", { event: { type: "click", x: rect[0] + rect[2] / 2, y: rect[1] + rect[3] / 2 }, awaitFrame: true });
  };
  const type = async (key, text) => {
    await rpc("input", { event: { focus_key: key }, awaitFrame: true });
    await rpc("input", { event: { type: "type", text, every: 0.01 }, awaitFrame: true });
  };
  const snap = async name => {
    const raw = join(stage, `snap-${tag}-${name}.png`);
    await rpc("snap", { path: raw });
    execFileSync("sips", ["-s", "format", "png", raw, "--out", join(out, `rune-${tag}-${name}.png`)], { stdio: "ignore" });
    rmSync(raw, { force: true });
    writeFileSync(join(out, `rune-${tag}-${name}-tree.json`), JSON.stringify((await tree()).tree));
  };
  const quitEarly = () => { if (child.exitCode === null) child.kill(); };
  try { await rpc("hello"); } catch (error) { quitEarly(); throw error; }
  let recording = true;
  await rpc("record.start", { path: join(out, `rune-${tag}.mp4`), fps: 24, maxDuration: 300 }).catch(error => {
    if (!error.message.includes("requires ffmpeg")) { quitEarly(); throw error; }
    recording = false;
    log("rune-video-skipped", { tag, why: "no ffmpeg" });
  });
  const quit = async () => {
    if (recording) await rpc("record.stop").catch(error => log("record-stop", { message: error.message }));
    // The inspector refuses quit without confirm. Its reply can be lost as the process exits, so the exit decides.
    const asked = rpc("quit", { confirm: true }).then(() => null, error => error.message);
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    let killed = false;
    await until("Rune quitting", exited, 15000).catch(async () => {
      killed = true;
      child.kill();
      await until("Rune killed", exited, 5000).catch(() => {});
    });
    const quitError = await Promise.race([asked, delay(0).then(() => "no reply before exit")]);
    log(killed ? "rune-killed" : "rune-quit", { tag, pid: child.pid, exit: child.exitCode, signal: child.signalCode, quitError });
    // Only exit 0 with no signal counts as the graceful quit the rehearsal claims.
    assert.ok(!killed && child.exitCode === 0 && child.signalCode === null,
      `Rune ${tag} did not quit cleanly: exit ${child.exitCode}, signal ${child.signalCode}, killed ${killed}`);
  };
  const keys = async (...names) => { for (const name of names) await rpc("input", { event: { type: "key", name }, awaitFrame: true }); };
  return { child, rpc, tree, node, press, type, keys, snap, quit };
}

/** The bundled terminal helpers running for a worker of this effort: PID and the runtime that runs them. */
const helpers = worker => execFileSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" }).split("\n")
  .filter(row => row.includes("Resources/terminal/bridge.mjs") && row.includes(effort) && (!worker || row.includes(worker)))
  .map(row => ({ pid: Number(row.trim().split(/\s+/)[0]), stageRuntime: row.includes(`${stage}/apps/Effort.app/`), bundle: row.includes(runeApp) }));
const control = n => n && { key: n.key, role: n.role, name: n.name, description: n.description ?? null, states: n.states ?? [], actions: n.actions ?? [] };
const terminalIds = id => ["conversation-view", "terminal-chat", "terminal", "terminal-surface", "terminal-status", "terminal-input", "terminal-reconnect", "composer"].map(p => `${p}:${target(id)}`);
async function terminalReceipt(rune, step, id) {
  const t = await rune.tree();
  const controls = terminalIds(id).map(k => control(t.nodes.find(n => n.key === k))).filter(Boolean);
  const r = { step, worker: id, helpers: helpers(id), allHelpers: helpers(), controls, typedIntoB: lines("worker-b-input.log") };
  writeFileSync(join(out, `terminal-${step}.json`), JSON.stringify(r, null, 1));
  log("terminal", { step, helpers: r.helpers, status: controls.find(c => c.key.startsWith("terminal-status:"))?.name,
    input: controls.find(c => c.key.startsWith("terminal-input:"))?.states ?? null, typedIntoB: r.typedIntoB.length });
  return r;
}
const focusedGrid = async (rune, id) => (await rune.node(`terminal-input:${target(id)}`))?.states?.includes("focused");

/** The actionable controls on screen: key, role, name and help, none missing and no key twice. */
const audits = {};
async function audit(rune, step) {
  const t = await rune.tree();
  const keys = t.nodes.map(n => n.key).filter(Boolean);
  const twice = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];
  const controls = t.nodes.filter(n => n.actions?.some(x => x === "click" || x === "focus" || x === "set-value"));
  audits[step] = controls.map(({ key, role, name, description, states, actions }) => ({ key, role, name, description, states: states ?? [], actions }));
  writeFileSync(join(out, "rune-controls.json"), JSON.stringify(audits, null, 1));
  const bare = controls.filter(n => !n.key || !n.name || !n.role || !n.description).map(n => n.key ?? n.role);
  log("audit", { step, controls: controls.length, duplicateKeys: twice, missingMetadata: bare });
  if (finalLeg) {
    assert.deepEqual(twice, [], `${step}: duplicate accessible keys`);
    assert.deepEqual(bare, [], `${step}: incomplete actionable control descriptions`);
  }
}
/** The system tree's view of those IDs while they are on screen, through the trusted AX proxy. */
async function axPoint(rune, step, ids) {
  if (receiptPath) {
    rmSync(`${receiptPath}.done`, { force: true });
    writeFileSync(receiptPath, JSON.stringify({ pid: rune.child.pid, step, ids, written: new Date().toISOString() }) + "\n");
    log("ax-receipt", { path: receiptPath, pid: rune.child.pid, step, ids });
    const deadline = performance.now() + Number(env0.DOGFOOD_RECEIPT_SECS ?? 0) * 1000;
    const start = performance.now();
    while (!existsSync(`${receiptPath}.done`) && performance.now() < deadline) await delay(500);
    log("ax-receipt-done", { step, done: existsSync(`${receiptPath}.done`), waited: Math.round((performance.now() - start) / 1000),
      root: existsSync(join(dirname(receiptPath), `ax-root-${step}.json`)) ? join(dirname(receiptPath), `ax-root-${step}.json`) : null });
    if (finalLeg) {
      assert.ok(existsSync(`${receiptPath}.done`), "the independent native accessibility receipt completed");
      const result = JSON.parse(readFileSync(join(dirname(receiptPath), `ax-root-${step}.json`), "utf8"));
      assert.equal(result.pid, rune.child.pid);
      assert.deepEqual(result.missing, []);
      assert.deepEqual(result.duplicate, []);
      assert.deepEqual(result.controls.map(control => control.identifier).sort(), [...ids].sort());
      assert.ok(result.controls.every(control => control.role && control.help && control.actions?.length));
    }
  }
  if (!ax) return;
  let code = 0, json = "";
  const run = () => {
    code = 0;
    try { json = execFileSync(ax, [String(rune.child.pid), ...ids], { encoding: "utf8", timeout: 15000 }); }
    catch (error) { code = error.status ?? -1; json = `${error.stdout ?? ""}${error.stderr ?? ""}`; }
  };
  run();
  if (code !== 0) { await delay(1500); run(); } // a window builds its system tree on the first request
  writeFileSync(join(out, `ax-${step}.json`), json);
  log("ax", { step, code, ids: ids.length });
  if (finalLeg) assert.equal(code, 0, "the live native accessibility collector passed");
}
const runeText = async rune => (await rune.tree()).nodes.map(n => [n.key, n.name, n.value].filter(Boolean).join(" ")).join("\n");
const composerValue = async (rune, id) => { const n = await rune.node(`composer:${target(id)}`); return n?.value ?? n?.name ?? null; };
const electronDraft = page => page.getByRole("textbox", { name: "Message Worker B" }).inputValue().catch(() => null);

// A small integrated Settings pass on the same local stage. Populated peer, archive and Setup
// scenarios use their existing dedicated fixtures; opening Setup here could inspect real accounts.
async function finalSettings(rune) {
  const effortConfig = join(env0.REX_EFFORT_HOME, "efforts", `${effort}.json`);
  const globalConfig = join(env0.REX_EFFORT_HOME, "burst.json");
  const before = [sha(effortConfig), sha(globalConfig)];
  await rune.press("settings");
  for (const section of ["notifications", "voice", "effort", "archived", "setup", "connections"]) {
    const item = await until(`Settings ${section} registered`, () => rune.node(`settings-section-${section}`));
    assert.ok(item.actions?.includes("click"), `${section} is available in integrated Settings`);
  }
  await rune.press("settings-section-notifications");
  const enabled = await until("Notifications preference", () => rune.node("notifications-enabled"));
  assert.ok(!enabled.states?.includes("checked"), "private notifications are off");
  for (const kind of ["notifyAsk", "notifyDone", "notifyMerge"]) {
    const node = await rune.node(`notifications-${kind}`);
    assert.ok(node?.states?.includes("disabled"), `${kind} is disabled while notifications are off`);
  }
  await rune.snap("settings-notifications");
  await rune.press("settings-section-effort");
  await until("local Effort settings read", async () => (await rune.tree()).nodes.some(n => n.key?.startsWith("value-")));
  await rune.snap("settings-effort");
  await rune.press("settings-section-archived");
  await until("empty private archive", () => rune.node("archived-empty"));
  await rune.snap("settings-archived");
  await rune.press("settings-section-connections");
  await until("no saved private connections", () => rune.node("connections-local-empty"));
  await rune.snap("settings-connections");
  await rune.press("settings-back");
  assert.deepEqual([sha(effortConfig), sha(globalConfig)], before, "read-only settings left configurations unchanged");
  await until("B's draft after Settings", async () => (await composerValue(rune, B)) === R_DRAFT);
}

let web, electron, rune;
try {
  if (finalLeg) {
    // A fresh, private state only. Do not enable notification banners or request a new permission.
    assert.equal(env0.REX_EFFORT_HOME, join(stage, "config"));
    writeFileSync(join(stage, "rune-state/client-settings.json"), JSON.stringify({
      "rex-effort:client-settings": { notifications: false },
    }), { flag: "wx" });
  }
  await until("the stage's Board", async () => (await board())?.inbox?.some(i => i.kind === "ask" && i.block === A), 40000);
  if (only === "browser") {
    await receipt("browser-only-before");
    web = await openBrowser();
    await web.page.getByText(QUESTION).first().waitFor({ timeout: 30000 });
    await web.snap("a-question");
    await web.open(B);
    await web.page.getByText(/Worker B tick/).first().waitFor({ timeout: 30000 });
    await web.snap("b-screen");
    await web.open(C);
    await delay(3000);
    await web.snap("c-failed");
    const restart = await restartOwner({
      away: async () => { await delay(7000); await web.snap("outage"); },
      back: async () => { await web.page.getByText(/Worker C|Worker B/).first().waitFor({ timeout: 30000 }); await delay(3000); await web.snap("reconnected"); },
    });
    await receipt("browser-only-after", { restart });
    log("done", { only });
  } else {
    assert.ok(runeApp && electronApp, "DOGFOOD_RUNE and DOGFOOD_ELECTRON");
    const before = await receipt("0-before");
    assert.equal(before.inbox.filter(i => i.kind === "ask").length, 1, "one open question before");

    // 1. Electron, first: the reference screens and a draft it must still have after the rollback.
    electron = await openElectron("1");
    await electron.open(A);
    await electron.page.getByText(QUESTION).first().waitFor({ timeout: 40000 });
    await electron.snap("a-question");
    await electron.open(B);
    const eComposer = electron.page.getByRole("textbox", { name: "Message Worker B" });
    await eComposer.waitFor({ timeout: 30000 });
    await eComposer.fill(E_DRAFT);
    await electron.snap("b-draft");
    log("electron-draft-before-selection", { value: await electronDraft(electron.page) });
    const terminalToggle = electron.page.locator("[data-terminal-toggle]");
    if (await terminalToggle.count()) {
      await terminalToggle.click();
      await delay(2500);
      await electron.snap("b-terminal");
      await electron.page.getByRole("button", { name: "Chat", exact: true }).click();
      await delay(800);
      log("electron-terminal", { switched: true, pressed: await terminalToggle.getAttribute("aria-pressed") });
    } else log("electron-terminal", { switched: false, reason: "no Chat/Terminal switch for this worker" });
    await electron.open(C);
    await delay(2500);
    await electron.snap("c-failed");
    // What Electron offers the exact failed worker C, for engine-backed parity with Rune below.
    const cToggle = electron.page.locator("[data-terminal-toggle]");
    electronC = { offered: (await cToggle.count()) > 0,
      enabled: (await cToggle.count()) > 0 && await cToggle.isEnabled(), engine: (await board())?.blocks?.find(b => b.id === C)?.state ?? null };
    log("electron-terminal-c", electronC);
    await electron.open(B);
    // The renderer saves drafts only for Team Lead conversations; a worker's is the composer's own state.
    const eSelection = await electronDraft(electron.page);
    log("electron-draft-after-selection", { value: eSelection, same: eSelection === E_DRAFT });
    await electron.quit();
    electron = null;
    await receipt("1-after-electron");

    // 2. Rune, with the browser beside it.
    rune = await openRune("1");
    await until("Rune's question for A", async () => (await runeText(rune)).toLowerCase().includes(QUESTION.toLowerCase()), 40000);
    await rune.snap("a-question");
    await audit(rune, "a-question");
    await rune.press(`worker:${target(B)}`);
    await until("Rune's composer for B", async () => !!(await rune.node(`composer:${target(B)}`)));
    await rune.type(`composer:${target(B)}`, R_DRAFT);
    await rune.snap("b-draft");
    await audit(rune, "b-draft");
    const runeTerminal = await rune.node(`terminal:${target(B)}`);
    log("rune-terminal", { key: `terminal:${target(B)}`, role: runeTerminal?.role, name: runeTerminal?.name, description: runeTerminal?.description, states: runeTerminal?.states, actions: runeTerminal?.actions });
    if (terminalLeg) {
      assert.ok(runeTerminal?.actions?.includes("click"), "Rune's Terminal is enabled for B");
      assert.deepEqual(helpers(), [], "no helper before Terminal");

      // 2a. Terminal attaches to exactly B, with one helper on the stage's runtime; one typed line reaches B.
      await rune.press(`terminal:${target(B)}`);
      await until("B's focused grid", () => focusedGrid(rune, B), 30000);
      let tr = await terminalReceipt(rune, "1-attached-b", B);
      assert.equal(tr.helpers.length, 1, "one helper for B");
      assert.ok(tr.helpers[0].stageRuntime && tr.helpers[0].bundle, "the helper is the bundle's, on the stage's own runtime");
      assert.equal(tr.allHelpers.length, 1, "no other helper");
      const firstHelper = tr.helpers[0].pid;
      await rune.rpc("input", { event: { type: "type", text: T_LINE, every: 0.01 }, awaitFrame: true });
      await rune.keys("Enter");
      await until("B's typed line", () => lines("worker-b-input.log").length === 1, 15000);
      await until("B echoing it", async () => (await runeText(rune)).includes(`B got: ${T_LINE}`), 15000);
      await rune.snap("b-terminal");
      await audit(rune, "b-terminal");
      if (!finalLeg) await axPoint(rune, "b-terminal", [...terminalIds(B).filter(k => !/^(terminal-reconnect|composer):/.test(k)), `worker:${target(A)}`, `worker:${target(B)}`, `worker:${target(C)}`]);

      // 2b. Switching to A retires B's attachment; back on B it attaches afresh, without focus or input.
      await rune.press(`worker:${target(A)}`);
      await until("B's helper retired", () => helpers(B).length === 0, 10000);
      if (finalLeg) {
        await rune.press(`terminal:${target(A)}`);
        await until("A attached with its own screen", async () => !!(await rune.node(`terminal-input:${target(A)}`)) && helpers(A).length === 1 && (await runeText(rune)).includes("Worker A ready."), 20000);
        const attachedA = await terminalReceipt(rune, "2a-a-attached", A);
        assert.equal(attachedA.allHelpers.length, 1, "only A's helper is running");
        assert.ok(attachedA.helpers[0].stageRuntime && attachedA.helpers[0].bundle);
        assert.notEqual(attachedA.helpers[0].pid, firstHelper);
        assert.deepEqual(lines("worker-a-answers.log"), [], "A's question remains unanswered");
        await rune.snap("a-terminal");
      }
      await terminalReceipt(rune, "2-switched-to-a", A);
      await rune.press(`worker:${target(B)}`);
      await until("B attached again", async () => !!(await rune.node(`terminal-input:${target(B)}`)) && helpers(B).length === 1, 20000);
      tr = await terminalReceipt(rune, "3-back-on-b", B);
      if (finalLeg) assert.equal(tr.allHelpers.length, 1, "A's helper retired when returning to B");
      assert.notEqual(tr.helpers[0].pid, firstHelper, "a fresh helper");
      assert.ok(!(await focusedGrid(rune, B)), "returning does not take focus");
      assert.equal(tr.typedIntoB.length, 1, "returning sent nothing");

      // 2c. The failed worker C. Its Rex block stays open after the failure and the engine reports it idle, not
      // exited, so both clients offer its Terminal (Electron's c-failed aria has the same toggle). Attach it, read
      // the failure on its grid, and leave it for B, which retires C's helper.
      await rune.press(`worker:${target(C)}`);
      await until("B's helper retired for C", () => helpers(B).length === 0, 10000);
      await delay(1500);
      const cTerminal = control(await rune.node(`terminal:${target(C)}`));
      const cEngine = (await board())?.blocks?.find(b => b.id === C);
      const cRex = JSON.parse(execFileSync("rex", ["--autostart=false", "block", "call", "-s", env0.DOGFOOD_SESSION, "-b", C, "process"], { encoding: "utf8" }));
      log("rune-terminal-c", { control: cTerminal, view: control(await rune.node(`conversation-view:${target(C)}`)), helpers: helpers(),
        engineState: cEngine?.state ?? null, engineNow: cEngine?.now ?? null, rexLastExit: cRex.last_exit ?? null, electron: electronC });
      // Parity: both clients offer C's Terminal from the same engine state. This fixture's engine projects an exited
      // shell block as state "" (Rex has its last_exit), so "exited" (no Terminal) is not reached here.
      assert.equal(!!cTerminal?.actions?.includes("click"), !!electronC?.enabled, "Rune and Electron offer C's Terminal alike");
      assert.equal(!!cTerminal?.actions?.includes("click"), cEngine?.state !== "exited", "the offer follows the engine's exited state");
      if (cTerminal?.actions?.includes("click")) {
        await rune.press(`terminal:${target(C)}`);
        await until("C's grid with its failure", async () => (await runeText(rune)).includes("build failed (exit 3)") && helpers(C).length === 1, 20000);
        await terminalReceipt(rune, "3c-failed-c", C);
        await rune.snap("c-terminal");
      }
    } else {
      await axPoint(rune, "b-draft", [`worker:${target(A)}`, `worker:${target(B)}`, `worker:${target(C)}`, `composer:${target(B)}`, `send:${target(B)}`, `terminal:${target(B)}`]);
      await rune.press(`worker:${target(C)}`);
      await delay(2000);
    }
    await rune.snap("c-failed");
    await audit(rune, "c-failed");

    web = await openBrowser();
    await web.page.getByText(QUESTION).first().waitFor({ timeout: 30000 });
    await web.snap("a-question");
    await web.open(B);
    await web.page.getByText(/Worker B tick/).first().waitFor({ timeout: 30000 });
    await web.snap("b-screen");
    log("browser", { terminalSwitch: await web.page.locator("[data-terminal-toggle]").count() });

    // 3. The owner stops and starts again under Rune and the browser.
    const terminalRestart = async () => {
      await until("B attached before the restart", async () => !!(await rune.node(`terminal-input:${target(B)}`)) && helpers(B).length === 1, 20000);
      const beforeLoss = (await terminalReceipt(rune, "4-before-owner-stop", B)).helpers[0].pid;
      const restart = await restartOwner({
        away: async () => {
          await until("B's helper retired with the owner", () => helpers(B).length === 0, 15000);
          await delay(5000);
          await rune.snap("b-outage");
          await web.snap("outage");
          await terminalReceipt(rune, "5-owner-stopped", B);
          log("outage", { rune: (await runeText(rune)).split("\n").filter(l => /conversation-status|unavailable|away|engine|terminal-status/i.test(l)).slice(0, 8) });
        },
        back: async () => {
          await until("Reconnect offered", async () => (await rune.node(`terminal-reconnect:${target(B)}`))?.actions?.includes("click"), 60000);
          await delay(3000);
          const waiting = await terminalReceipt(rune, "6-owner-back-before-reconnect", B);
          assert.deepEqual(waiting.helpers, [], "nothing attached by itself");
          assert.ok(!waiting.controls.some(c => c.key.startsWith("terminal-input:")), "no grid before Reconnect");
          await rune.snap("b-before-reconnect");
          await rune.press(`terminal-reconnect:${target(B)}`);
          await until("B reattached", async () => !!(await rune.node(`terminal-input:${target(B)}`)) && helpers(B).length === 1, 30000);
          const again = await terminalReceipt(rune, "7-reconnected", B);
          assert.notEqual(again.helpers[0].pid, beforeLoss, "a new helper");
          assert.equal(again.typedIntoB.length, 1, "nothing replayed into B");
          await rune.snap("b-reconnected");
          await web.page.getByText(/Worker B tick/).first().waitFor({ timeout: 40000 });
          await web.snap("reconnected");
        },
      });
      // Chat retires the attachment and returns the caret to B's own draft.
      await rune.press(`terminal-chat:${target(B)}`);
      await until("B's helper retired by Chat", () => helpers(B).length === 0, 10000);
      return restart;
    };
    await rune.press(`worker:${target(B)}`);
    if (terminalLeg) await until("C's helper retired for B", () => helpers(C).length === 0, 10000);
    const restart = terminalLeg ? await terminalRestart() : await restartOwner({
      away: async () => {
        await delay(7000);
        await rune.snap("b-outage");
        await web.snap("outage");
        log("outage", { rune: (await runeText(rune)).split("\n").filter(l => /conversation-status|unavailable|away|engine/i.test(l)).slice(0, 8) });
      },
      back: async () => {
        await until("Rune's B again", async () => (await runeText(rune)).includes("Worker B tick"), 40000);
        await delay(2000);
        await rune.snap("b-reconnected");
        await web.page.getByText(/Worker B tick/).first().waitFor({ timeout: 40000 });
        await web.snap("reconnected");
      },
    });
    const kept = await composerValue(rune, B);
    if (terminalLeg) log("rune-chat-after-terminal", { focused: (await rune.node(`composer:${target(B)}`))?.states?.includes("focused") ?? false });
    log("rune-draft-after-restart", { kept, same: kept === R_DRAFT });
    if (finalLeg) assert.equal(kept, R_DRAFT, "B's own draft survives switching and restarting the owner");
    await receipt("2-after-restart", { restart, runeDraftAfterRestart: kept === R_DRAFT });
    if (finalLeg) await finalSettings(rune);

    // 4. Rune quits and opens again on the same owner. Unset first, so a failed quit is not tried twice.
    const first = rune;
    rune = null;
    await first.quit();
    await until("no helper after quit", () => helpers().length === 0, 10000);
    log("rune-helpers-after-quit", { tag: "1", helpers: helpers() });
    rune = await openRune("2");
    await until("Rune's question for A", async () => (await runeText(rune)).toLowerCase().includes(QUESTION.toLowerCase()), 40000);
    await rune.press(`worker:${target(B)}`);
    await delay(1500);
    const relaunched = await composerValue(rune, B);
    assert.deepEqual(helpers(), [], "a relaunch attaches nothing by itself");
    await rune.snap("b-relaunched");
    log("rune-draft-after-relaunch", { value: relaunched, same: relaunched === R_DRAFT });
    await rune.press("settings");
    await rune.press("settings-section-about");
    const about = async key => (await rune.node(`about-${key}`))?.name;
    const path = await until("the engine's process in About", async () => {
      const name = await about("engine-path");
      return name?.includes(`(process ${ownerPid()})`) && name;
    });
    const builds = { preview: await about("preview-commit"), engine: await about("engine-commit"), status: await about("engine-status") };
    log("rune-about", { ...builds, path });
    await rune.snap("about");
    if (env0.DOGFOOD_REVISION) {
      assert.equal(builds.preview, `Commit: ${env0.DOGFOOD_REVISION}`);
      assert.equal(builds.engine, `Commit: ${env0.DOGFOOD_REVISION}`);
      assert.equal(builds.status, "Status: Has everything this preview uses");
    }
    await rune.press("settings-back");
    if (finalLeg) {
      assert.equal(relaunched, "", "ordinary unsent worker drafts are in memory on current main");
      await rune.type(`composer:${target(B)}`, SEND_LINE);
      await until("B's Send enabled", async () => (await rune.node(`send:${target(B)}`))?.actions?.includes("click"));
      await rune.snap("b-send-ready");
      await axPoint(rune, "b-send-ready", [`worker:${target(A)}`, `worker:${target(B)}`, `composer:${target(B)}`, `send:${target(B)}`]);
      await rune.press(`send:${target(B)}`);
      await until("B received the composer send", () => lines("worker-b-input.log").length === 2, 30000);
      await until("accepted send cleared B's draft", async () => (await composerValue(rune, B)) === "", 15000);
      const sent = await receipt("3a-rune-send");
      assert.deepEqual(sent.linesTypedIntoB.map(l => l.replace(/^\S+ /, "")), [T_LINE, SEND_LINE]);
      assert.deepEqual(sent.answersReceivedByA, [], "sending to B did not answer A");
      assert.ok(sent.inbox.some(i => i.kind === "ask" && i.block === A), "A's open question survived B's send");
      await rune.snap("b-send-accepted");
    }
    const second = rune;
    rune = null;
    await second.quit();
    await until("no helper after quit", () => helpers().length === 0, 10000);
    log("rune-helpers-after-quit", { tag: "2", helpers: helpers() });
    await receipt("3-after-rune", { runeDraftAfterRelaunch: relaunched === R_DRAFT });

    // 5. The rollback: Electron again, same owner and profile, and work.
    electron = await openElectron("2");
    await electron.open(A);
    await electron.page.getByText(QUESTION).first().waitFor({ timeout: 40000 });
    await electron.snap("a-question");
    await electron.open(B);
    await electron.page.getByRole("textbox", { name: "Message Worker B" }).waitFor({ timeout: 30000 });
    const eKept = await electronDraft(electron.page);
    log("electron-draft-after-rollback", { kept: eKept, same: eKept === E_DRAFT });
    await electron.snap("b-draft");
    await electron.open(A);
    const aComposer = electron.page.getByRole("textbox", { name: "Message Worker A" });
    await aComposer.waitFor({ timeout: 30000 });
    await aComposer.fill(ANSWER);
    await aComposer.press("Enter");
    await until("A's answer", () => lines("worker-a-answers.log").length > 0, 30000);
    await until("the question settled", async () => !(await board())?.inbox?.some(i => i.kind === "ask" && i.block === A), 30000);
    await delay(2000);
    await electron.snap("a-answered");
    await electron.page.goto(electron.page.url().replace(/#.*$/, `#/local/${encodeURIComponent(effort)}`)).catch(() => electron.go(`#/local/${encodeURIComponent(effort)}`));
    await delay(3000);
    await electron.snap("dashboard");
    const after = await receipt("4-after-rollback", { electronDraftAfterRollback: eKept === E_DRAFT });
    assert.deepEqual(after.answersReceivedByA.map(l => l.replace(/^\S+ /, "")), [ANSWER], "A got the one answer, once");
    assert.deepEqual(after.linesTypedIntoB.map(l => l.replace(/^\S+ /, "")), finalLeg ? [T_LINE, SEND_LINE] : terminalLeg ? [T_LINE] : [], "B got exactly the intended input, with no replay");
    assert.equal(after.rexSession, before.rexSession);
    assert.deepEqual(after.workers.map(w => w.id), before.workers.map(w => w.id), "the same workers");
    assert.deepEqual(after.checkouts.map(c => c.path), before.checkouts.map(c => c.path), "the same checkouts");
    if (finalLeg) {
      assert.equal(after.host, before.host);
      assert.equal(after.effort, before.effort);
      assert.notEqual(after.ownerPid, before.ownerPid, "the owner restarted");
      assert.deepEqual(after.checkouts.map(({ path, branch, writer }) => ({ path, branch, writer })),
        before.checkouts.map(({ path, branch, writer }) => ({ path, branch, writer })), "checkout branches and writers survived rollback");
      assert.ok(after.inbox.some(i => i.kind === "done" && i.block === A), "A's question resolved to Done");
    }
    await electron.quit();
    electron = null;
    log("done", { out });
  }
} catch (error) {
  log("error", { message: error.message });
  await web?.page.screenshot({ path: join(out, "browser-failure.png") }).catch(() => {});
  await electron?.page.screenshot({ path: join(out, "electron-failure.png") }).catch(() => {});
  if (rune) await rune.rpc("snap", { path: join(out, "rune-failure.png") }).catch(() => {});
  process.exitCode = 1;
} finally {
  if (rune) await rune.quit().catch(() => rune.child.kill());
  if (electron) await electron.quit().catch(() => process.kill(electron.child.pid, "SIGKILL"));
  if (web) {
    await web.context.close();
    const dir = join(out, "browser-video");
    for (const [i, f] of (existsSync(dir) ? readdirSync(dir) : []).entries()) renameSync(join(dir, f), join(out, `browser-${i}.webm`));
    await web.browser.close();
  }
}
