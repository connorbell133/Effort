// The EFT-380 paired sidebar rail proof on a dogfood stage (scripts/dogfood/stage.sh): the same steps in a
// disposable Electron (test bundle ID, private profile, over CDP) and the bare Rune binary (private
// EFFORT_RUNE_STATE, its inspector): a drag, a drag past the maximum, a double-click reset, a drag and ⌘B,
// a clean quit and relaunch on the same profile or state, then a collapse drag. Each step logs the sidebar,
// rail, conversation and inspector rects and the saved state. Hold mac-live-slot. Source the stage's env.sh:
//
//   SIDEBAR_RUNE=/abs/effort-rune SIDEBAR_PLAYWRIGHT=/abs/dir-with-playwright-core SIDEBAR_CDP_PORT=N \
//     SIDEBAR_BRIDGE_PORT=N [SIDEBAR_RECEIPT=/abs/receipt.json] node scripts/sidebar/pair.mjs
//
// SIDEBAR_ONLY=electron runs Electron's motion alone (drag, ⌘B, relaunch, ⌘B) and records it by CDP
// screencast. SIDEBAR_ONLY=settings runs Rune alone: Settings opened from the sidebar over a resized rail,
// Tab and a drag behind the modal, and Escape back to the same width.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const env0 = process.env;
const { DOGFOOD_STAGE: stage, DOGFOOD_EFFORT: effort, DOGFOOD_BLOCKS: blockList, DOGFOOD_ELECTRON: electronApp,
  SIDEBAR_RUNE: rune, SIDEBAR_RECEIPT: receiptPath } = env0;
assert.match(stage ?? "", /^\/private\/tmp\/eft368\.[^/]+$/);
assert.ok(rune?.startsWith("/") && existsSync(rune), "SIDEBAR_RUNE: the bare binary built from this tree");
const cdpPort = Number(env0.SIDEBAR_CDP_PORT), bridgePort = Number(env0.SIDEBAR_BRIDGE_PORT);
for (const p of [cdpPort, bridgePort]) assert.ok(p > 1024 && p !== 5199, `port ${p}`);
const [A] = blockList.split(" ");
const out = join(stage, "evidence-380");
const runeState = join(stage, "rune-state-380");
mkdirSync(out, { recursive: true });
const started = performance.now();
const log = (event, fields = {}) => {
  const line = JSON.stringify({ t: +((performance.now() - started) / 1000).toFixed(2), event, ...fields });
  console.log(line);
  writeFileSync(join(out, "pair.jsonl"), line + "\n", { flag: "a" });
};
const until = async (what, read, ms = 40000) => {
  const deadline = performance.now() + ms;
  for (;;) {
    let last;
    try { last = await read(); } catch (error) { if (performance.now() >= deadline) throw error; }
    if (last) return last;
    assert.ok(performance.now() < deadline, `never saw ${what}`);
    await delay(200);
  }
};
const sha = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const require = createRequire(join(env0.SIDEBAR_PLAYWRIGHT ?? "/nonexistent", "package.json"));
const { chromium } = require("playwright-core");

// The user's own Rune state folders: they must not gain or change a sidebar.json.
const userFolders = ["Effort Rune", "com.connorbell133.effort.rune-preview"]
  .map(f => join(env0.HOME, "Library/Application Support", f, "sidebar.json"));
const userState = () => userFolders.map(p => existsSync(p) ? `${p} ${statSync(p).mtimeMs} ${sha(p)}` : `${p} absent`);
const front = () => execFileSync("lsappinfo", ["info", "-only", "bundleid", execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim()], { encoding: "utf8" })
  .match(/(?:bundleID|"CFBundleIdentifier")="([^"]+)"/)?.[1] ?? null;
const pasteboard = () => createHash("sha256").update(execFileSync("pbpaste", { encoding: "buffer" })).digest("hex");
const before = { user: userState(), front: front(), pasteboard: pasteboard() };
log("before", before);

const results = { electron: {}, rune: {} };
// Every window this run opened, so a failed step still closes it.
const opened = new Set();
const record = (client, step, m) => { results[client][step] = m; log("step", { client, step, ...m }); };

// ---- Electron, over CDP: the shared renderer in its desktop shell, on its own profile.
async function openElectron(tag) {
  const env = { ...env0, REX_EFFORT_USER_DATA: join(stage, "electron-profile-380"), REX_EFFORT_HTTP_PORT: String(bridgePort) };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(join(electronApp, "Contents/MacOS/Effort"), [`--remote-debugging-port=${cdpPort}`],
    { env, stdio: "ignore", detached: true });
  opened.add(child);
  log("electron-started", { tag, pid: child.pid, mainJs: sha(join(electronApp, "Contents/Resources/app/out/main/index.js")) });
  const browser = await until("Electron's CDP", () => chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`).catch(() => null));
  const page = await until("Electron's window", () => browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith("file:")));
  await page.waitForLoadState("domcontentloaded");
  // SIDEBAR_ONLY=electron: the window as CDP screencasts it, each frame lasting until the next (dogfood/pair.mjs's recording).
  const cast = env0.SIDEBAR_ONLY === "electron";
  const frames = join(out, `electron-${tag}-frames`);
  if (cast) mkdirSync(frames, { recursive: true });
  const cdp = cast && await page.context().newCDPSession(page);
  const stamps = [];
  if (cast) cdp.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
    const file = `f${String(stamps.length + 1).padStart(5, "0")}.jpg`;
    writeFileSync(join(frames, file), Buffer.from(data, "base64"));
    stamps.push([file, metadata.timestamp]);
    await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  if (cast) await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: 1280, maxHeight: 820 });
  await page.evaluate(r => { location.hash = r; }, `#/local/${encodeURIComponent(effort)}/${encodeURIComponent(A)}`);
  await until("Electron's sidebar toggle", () => page.locator("[data-sidebar=trigger]").count());
  const measure = () => page.evaluate(() => {
    const r = sel => { const b = document.querySelector(sel)?.getBoundingClientRect(); return b && b.width > 0 ? [b.x, b.y, b.width, b.height].map(Math.round) : null; };
    const open = document.querySelector("[data-slot=sidebar-wrapper]")?.getAttribute("data-sidebar-state");
    return { window: [innerWidth, innerHeight], state: open, sidebar: open === "expanded" ? r("[data-slot=sidebar-container]") : null,
      rail: open === "expanded" ? r("[data-slot=sidebar-rail]") : null, main: r("main[data-slot=sidebar-inset]"),
      // The docked panel's tab bar spans the panel: its x and width are the panel's.
      inspector: r("[data-right-panel-tabbar]"),
      saved: { open: localStorage.getItem("chat_thread_sidebar_open"), width: localStorage.getItem("chat_thread_sidebar_width") } };
  });
  const railX = async () => { const m = await measure(); return m.rail[0] + m.rail[2] / 2; };
  const drag = async (x, to) => {
    await page.mouse.move(x, 300); await page.mouse.down();
    for (let i = 1; i <= 10; i++) { await page.mouse.move(x + (to - x) * i / 10, 300); await delay(20); }
    await page.mouse.up(); await delay(300);
  };
  const quit = async () => {
    if (cast) await cdp.send("Page.stopScreencast").catch(() => {});
    await browser.close().catch(() => {});
    process.kill(child.pid, "SIGTERM");
    await until("Electron quitting", () => child.exitCode !== null || child.signalCode !== null, 20000);
    if (stamps.length > 1) {
      const list = stamps.map(([file, t], i) => `file '${file}'\nduration ${Math.max(0.01, (stamps[i + 1]?.[1] ?? t + 1) - t).toFixed(3)}`).join("\n");
      writeFileSync(join(frames, "list.txt"), `${list}\nfile '${stamps.at(-1)[0]}'\n`);
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(frames, "list.txt"),
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p", "-r", "24", join(out, `electron-${tag}.mp4`)]);
    }
    if (cast) rmSync(frames, { recursive: true, force: true });
    log("electron-quit", { tag, pid: child.pid, exit: child.exitCode, signal: child.signalCode, frames: stamps.length });
  };
  return {
    measure, quit, snap: name => page.screenshot({ path: join(out, `electron-${tag}-${name}.png`) }),
    dragBy: async dx => { const x = await railX(); await drag(x, x + dx); },
    dragTo: async to => drag(await railX(), to),
    dblclick: async () => { await page.mouse.dblclick(await railX(), 300); await delay(300); },
    toggle: async () => { await page.keyboard.press("Meta+b"); await delay(400); },
    click: async () => { await page.locator("[data-sidebar-control] [data-sidebar=trigger]").click(); await delay(400); },
  };
}

// ---- The bare Rune binary, in front so the system's accessibility tree is complete, driven by its inspector.
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
const part = id => id.replace(/%/g, "%25").replace(/:/g, "%3A").replace(/\//g, "%2F");
async function openRune(tag, size) {
  log("rune-binary", { path: rune, sha256: sha(rune) });
  const child = spawn(rune, ["--inspect-socket", "stdin", "--size", `${size[0]}x${size[1]}`, "--theme", "dark"], {
    env: { ...env0, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: runeState, EFFORT_RUNE_APPS: join(stage, "apps"),
      EFFORT_RUNE_LINK: `/local/${encodeURIComponent(effort)}/${encodeURIComponent(A)}` },
    stdio: ["pipe", "pipe", "pipe"],
  });
  opened.add(child);
  child.stderr.on("data", d => writeFileSync(join(out, `rune-${tag}.log`), d, { flag: "a" }));
  child.stdin.on("error", () => {});
  log("rune-started", { tag, pid: child.pid, state: runeState });
  const pending = new Map();
  let next = 0;
  createInterface({ input: child.stdout }).on("line", line => { try { const r = JSON.parse(line); pending.get(r.id)?.(r); } catch { /* diagnostics */ } });
  const rpc = (method, params = {}) => new Promise((done, fail) => {
    const id = ++next;
    const stop = setTimeout(() => { pending.delete(id); fail(Error(`${method} timed out`)); }, 10000);
    pending.set(id, r => { pending.delete(id); clearTimeout(stop); r.error ? fail(Error(`${method}: ${r.error.message}`)) : done(r.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const input = event => rpc("input", { event, awaitFrame: true });
  const tree = async () => { const t = await rpc("tree"); return { ...t, nodes: flatten(t.tree.accessibility) }; };
  const inspectorKey = `inspector:local:${part(effort)}:${part(A)}`;
  const measure = async () => {
    const t = await tree();
    const r = key => t.tree.elements.find(e => e.key === key)?.rect?.map(Math.round) ?? null;
    const file = join(runeState, "sidebar.json");
    const rail = t.nodes.find(n => n.key === "sidebar-rail");
    return { window: size, state: r("sidebar") ? "expanded" : "collapsed", sidebar: r("sidebar"), rail: r("sidebar-rail"),
      main: r("conversation"), inspector: r(inspectorKey),
      ax: rail && { role: rail.role, name: rail.name, range: rail.range, actions: rail.actions, custom: rail.customActions?.map(a => a.description) },
      saved: existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null };
  };
  await rpc("hello");
  await rpc("record.start", { path: join(out, `rune-${tag}.mp4`), fps: 24, maxDuration: 120 });
  await until("Rune's sidebar toggle", async () => (await tree()).nodes.some(n => n.key === "sidebar-toggle"));
  const railX = async () => { const m = await measure(); return m.rail[0] + m.rail[2] / 2; };
  const quit = async () => {
    await rpc("record.stop").catch(e => log("record-stop", { message: e.message }));
    const asked = rpc("quit", { confirm: true }).then(() => null, e => e.message);
    await until("Rune quitting", () => child.exitCode !== null || child.signalCode !== null, 15000);
    log("rune-quit", { tag, pid: child.pid, exit: child.exitCode, signal: child.signalCode, reply: await Promise.race([asked, delay(0).then(() => "none")]) });
    assert.ok(child.exitCode === 0 && child.signalCode === null, "Rune quit cleanly");
  };
  return {
    pid: child.pid, measure, quit, tree,
    snap: async name => {
      const raw = join(stage, `snap-380-${tag}-${name}.png`);
      await rpc("snap", { path: raw });
      execFileSync("sips", ["-s", "format", "png", "-Z", "1216", raw, "--out", join(out, `rune-${tag}-${name}.png`)], { stdio: "ignore" });
      rmSync(raw, { force: true });
    },
    dragBy: async dx => { await input({ type: "drag", x: await railX(), y: 300, dx, dy: 0, dur: 0.3 }); await delay(200); },
    dragTo: async to => { const x = await railX(); await input({ type: "drag", x, y: 300, dx: to - x, dy: 0, dur: 0.3 }); await delay(200); },
    dblclick: async () => { await input({ type: "double-click", x: await railX(), y: 300 }); await delay(300); },
    toggle: async () => { await input({ type: "key", name: "b", cmd: true }); await delay(300); },
    key: async name => { await input({ type: "key", name }); await delay(150); },
    click: async (key = "sidebar-toggle") => {
      // An action names the tree revision it read; a frame in between makes it stale, so read again.
      for (let attempt = 0; ; attempt++) {
        const t = await tree();
        try { await rpc("action", { revision: t.revision, key, action: "click", awaitFrame: true }); break; }
        catch (error) { if (attempt > 8 || !error.message.includes("stale tree revision")) throw error; await delay(80); }
      }
      await delay(300);
    },
  };
}

/** The same steps in either client: `open(tag)` launches it on the same profile or state each time. */
async function steps(client, open) {
  let w = await open("first");
  record(client, "launch", await w.measure());
  await w.dragBy(100);
  record(client, "drag+100", await w.measure());
  await w.dragTo(5000);
  record(client, "drag-past-max", await w.measure());
  await w.snap("max");
  await w.dblclick();
  record(client, "double-click", await w.measure());
  await w.dragBy(150);
  record(client, "drag+150", await w.measure());
  await w.click();
  record(client, "click-collapse", await w.measure());
  await w.click();
  record(client, "click-restore", await w.measure());
  await w.toggle();
  record(client, "cmd-b-collapse", await w.measure());
  await w.quit();
  w = await open("relaunch");
  record(client, "relaunch", await w.measure());
  await w.snap("relaunch");
  await w.toggle();
  record(client, "cmd-b-restore", await w.measure());
  await w.snap("restored");
  if (client === "rune" && receiptPath) {
    // The trusted AX collector reads this window's own PID while the restored rail is on screen.
    rmSync(`${receiptPath}.done`, { force: true });
    writeFileSync(receiptPath, JSON.stringify({ pid: w.pid, ids: ["sidebar-rail", "sidebar", "sidebar-toggle"], written: new Date().toISOString() }) + "\n");
    log("ax-receipt", { path: receiptPath, pid: w.pid });
    const deadline = performance.now() + Number(env0.SIDEBAR_RECEIPT_SECS ?? 120) * 1000;
    while (!existsSync(`${receiptPath}.done`) && performance.now() < deadline) await delay(500);
    log("ax-receipt-done", { done: existsSync(`${receiptPath}.done`) });
  }
  await w.dragTo(40);
  record(client, "collapse-drag", await w.measure());
  await w.toggle();
  record(client, "cmd-b-after-collapse", await w.measure());
  await w.quit();
}

/** SIDEBAR_ONLY=electron: Electron's motion alone, for the side-by-side with Rune's recorded clips. */
async function motion(open) {
  let w = await open("motion-first");
  record("electron", "launch", await w.measure());
  await w.dragBy(150);
  record("electron", "drag+150", await w.measure());
  await w.toggle();
  record("electron", "cmd-b-collapse", await w.measure());
  await delay(600);
  await w.quit();
  w = await open("motion-relaunch");
  record("electron", "relaunch", await w.measure());
  await w.toggle();
  record("electron", "cmd-b-restore", await w.measure());
  await delay(600);
  await w.quit();
}

/** SIDEBAR_ONLY=settings: Rune alone, Settings (EFT-381's modal) opened from the sidebar over a resized rail. */
async function settings(size) {
  const w = await openRune("settings", size);
  const focused = t => t.nodes.filter(n => n.states?.includes("focused")).map(n => n.key);
  await w.dragBy(128);
  const resized = await w.measure();
  record("rune", "drag+128", resized);
  await w.click("settings");
  let t = await w.tree();
  const open = { focused: focused(t), rail: t.nodes.some(n => n.key === "sidebar-rail"), modal: t.nodes.some(n => n.key === "settings-page") };
  await w.snap("open");
  const tabbed = [];
  for (let i = 0; i < 10; i++) { await w.key("Tab"); tabbed.push(...focused(await w.tree())); }
  await w.dragBy(150);
  const afterDrag = await w.measure();
  await w.key("Escape");
  await delay(300);
  t = await w.tree();
  const closed = { ...(await w.measure()), focused: focused(t), settings: t.nodes.some(n => n.key === "settings-page") };
  await w.snap("closed");
  const ok = open.modal && open.focused.includes("settings-page") && !open.rail
    && !tabbed.includes("sidebar-rail") && !tabbed.some(k => k === "settings" || k.startsWith("session:"))
    && afterDrag.saved?.chat_thread_sidebar_width === resized.saved?.chat_thread_sidebar_width
    && !closed.settings && closed.focused.includes("settings")
    && closed.sidebar?.[2] === resized.sidebar?.[2] && closed.ax?.range?.[0] === resized.ax?.range?.[0];
  log("settings-check", { ok, pid: w.pid, open, tabbed: [...new Set(tabbed)], savedDuring: afterDrag.saved, closed: { focused: closed.focused, sidebar: closed.sidebar, range: closed.ax?.range, saved: closed.saved } });
  await w.quit();
  assert.ok(ok, "Settings over the rail");
}

try {
  if (env0.SIDEBAR_ONLY === "settings") { await settings([1280, 820]); process.exitCode = 0; }
  else if (env0.SIDEBAR_ONLY === "electron") { await motion(openElectron); process.exitCode = 0; }
  else {
  await steps("electron", openElectron);
  const size = results.electron.launch.window;
  await steps("rune", tag => openRune(tag, size));
  }
} finally {
  for (const child of opened) {
    if (child.exitCode === null && child.signalCode === null) { child.kill(); log("killed-after-error", { pid: child.pid }); }
  }
  const after = { user: userState(), front: front(), pasteboard: pasteboard() };
  if (after.front !== before.front && before.front) {
    execFileSync("osascript", ["-e", `tell application id "${before.front}" to activate`], { stdio: "ignore" });
    after.frontRestored = front();
  }
  const written = execFileSync("find", [stage, "-name", "sidebar.json"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  log("after", { ...after, userUnchanged: JSON.stringify(after.user) === JSON.stringify(before.user),
    pasteboardUnchanged: after.pasteboard === before.pasteboard, sidebarJsonInStage: written,
    evidence: readdirSync(out).length });
  // Per step: the same open state, sidebar rect and saved width (Electron's string, Rune's number) in both.
  const parity = env0.SIDEBAR_ONLY ? [] : Object.keys(results.electron).map(step => {
    const [e, r] = [results.electron[step], results.rune[step]];
    const same = !!r && e.state === r.state && JSON.stringify(e.sidebar) === JSON.stringify(r.sidebar)
      && String(e.saved.width ?? null) === String(r.saved?.chat_thread_sidebar_width ?? null);
    return { step, same, electron: [e.state, e.sidebar?.[2] ?? null, e.saved.width], rune: r && [r.state, r.sidebar?.[2] ?? null, r.saved?.chat_thread_sidebar_width ?? null] };
  });
  log("parity", { all: parity.every(p => p.same), steps: parity });
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
}
