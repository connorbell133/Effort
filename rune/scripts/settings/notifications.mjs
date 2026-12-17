// The EFT-382 paired Settings → Notifications proof on a dogfood stage (scripts/dogfood/stage.sh): the same
// steps in a disposable Electron (test bundle ID, private profile, over CDP) and the bare Rune binary (private
// EFFORT_RUNE_STATE, its inspector), each recorded: Settings → Notifications at its defaults; Done off; System
// notifications off (every kind unavailable, keeping its value); a clean quit and relaunch on the same profile or
// state that restores them; then each switch back on. Each step logs the rows' and controls' rects, their
// checked and disabled states and the saved values. Send a test runs only with NOTIFY_TEST=1, once a
// notification is coordinated: a fresh bundle ID may make macOS ask for permission. NOTIFY_THEME=dark draws both dark. Hold mac-live-slot.
// Source the stage's env.sh:
//
//   NOTIFY_RUNE=/abs/effort-rune NOTIFY_PLAYWRIGHT=/abs/dir-with-playwright-core \
//     NOTIFY_CDP_PORT=N NOTIFY_BRIDGE_PORT=N node scripts/settings/notifications.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const env0 = process.env;
const { DOGFOOD_STAGE: stage, DOGFOOD_ELECTRON: electronApp, NOTIFY_RUNE: rune } = env0;
assert.match(stage ?? "", /^\/private\/tmp\/eft368\.[^/]+$/);
assert.ok(rune?.startsWith("/") && existsSync(rune), "NOTIFY_RUNE: the bare binary built from this tree");
const cdpPort = Number(env0.NOTIFY_CDP_PORT), bridgePort = Number(env0.NOTIFY_BRIDGE_PORT);
for (const p of [cdpPort, bridgePort]) assert.ok(p > 1024 && p !== 5199, `port ${p}`);
const out = join(stage, "evidence-382-notify");
const runeState = join(stage, "rune-state-382-notify");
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
const require = createRequire(join(env0.NOTIFY_PLAYWRIGHT ?? "/nonexistent", "package.json"));
const { chromium } = require("playwright-core");

// The user's own Rune state folders must not gain or change a client-settings.json.
const userFolders = ["Effort Rune", "com.connorbell133.effort.rune-preview"]
  .map(f => join(env0.HOME, "Library/Application Support", f, "client-settings.json"));
const userState = () => userFolders.map(p => existsSync(p) ? `${p} ${statSync(p).mtimeMs} ${sha(p)}` : `${p} absent`);
const front = () => execFileSync("lsappinfo", ["info", "-only", "bundleid", execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim()], { encoding: "utf8" })
  .match(/(?:bundleID|"CFBundleIdentifier")="([^"]+)"/)?.[1] ?? null;
const pasteboard = () => createHash("sha256").update(execFileSync("pbpaste", { encoding: "buffer" })).digest("hex");
const before = { user: userState(), front: front(), pasteboard: pasteboard() };
log("before", before);

const results = { electron: {}, rune: {} };
const opened = new Set();
const record = (client, step, m) => { results[client][step] = m; log("step", { client, step, ...m }); };
const SWITCHES = { enabled: "System notifications", notifyAsk: "Questions", notifyDone: "Done", notifyMerge: "Ready to merge" };
const KEYS = ["notifications", "notifyAsk", "notifyDone", "notifyMerge"];

// ---- Electron, over CDP: the shared renderer in its desktop shell, on its own profile.
async function openElectron(tag) {
  const env = { ...env0, REX_EFFORT_USER_DATA: join(stage, "electron-profile-382-notify"), REX_EFFORT_HTTP_PORT: String(bridgePort) };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(join(electronApp, "Contents/MacOS/Effort"), [`--remote-debugging-port=${cdpPort}`],
    { env, stdio: "ignore", detached: true });
  opened.add(child);
  log("electron-started", { tag, pid: child.pid });
  const browser = await until("Electron's CDP", () => chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`).catch(() => null));
  const page = await until("Electron's window", () => browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith("file:")));
  await page.waitForLoadState("domcontentloaded");
  const frames = join(out, `electron-${tag}-frames`);
  mkdirSync(frames, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const stamps = [];
  cdp.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
    const file = `f${String(stamps.length + 1).padStart(5, "0")}.jpg`;
    writeFileSync(join(frames, file), Buffer.from(data, "base64"));
    stamps.push([file, metadata.timestamp]);
    await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: 1280, maxHeight: 820 });
  // NOTIFY_THEME=dark: the System mode's dark reference, as the Mac would report it.
  if (env0.NOTIFY_THEME === "dark") await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => { location.hash = "#/settings/notifications"; });
  await until("Electron's Notifications page", () => page.locator("#notifications-test").count());
  await delay(400);
  const measure = () => page.evaluate(([switches, keys]) => {
    const r = el => { const b = el?.getBoundingClientRect(); return b && b.width > 0 ? [b.x, b.y, b.width, b.height].map(v => +v.toFixed(2)) : null; };
    const client = JSON.parse(localStorage.getItem("rex-effort:client-settings") ?? "{}");
    const row = id => document.getElementById(`notifications-${id}`);
    const control = id => row(id)?.querySelector("[role=switch]");
    return {
      window: [innerWidth, innerHeight],
      group: r(document.querySelector("#notifications [data-slot=settings-group]")),
      rows: Object.fromEntries([...Object.keys(switches), "test"].map(id => [id, r(row(id))])),
      switches: Object.fromEntries(Object.keys(switches).map(id => [id, {
        rect: r(control(id)), checked: control(id)?.getAttribute("aria-checked") === "true",
        disabled: control(id)?.hasAttribute("data-disabled") ?? null, rowDisabled: row(id)?.getAttribute("aria-disabled") === "true" }])),
      test: r(row("test")?.querySelector("button")),
      description: row("enabled")?.querySelector("p")?.textContent ?? null,
      saved: Object.fromEntries(keys.map(k => [k, client[k] ?? null])),
    };
  }, [SWITCHES, KEYS]);
  const quit = async () => {
    await cdp.send("Page.stopScreencast").catch(() => {});
    await browser.close().catch(() => {});
    process.kill(child.pid, "SIGTERM");
    await until("Electron quitting", () => child.exitCode !== null || child.signalCode !== null, 20000);
    if (stamps.length > 1) {
      const list = stamps.map(([file, t], i) => `file '${file}'\nduration ${Math.max(0.01, (stamps[i + 1]?.[1] ?? t + 1) - t).toFixed(3)}`).join("\n");
      writeFileSync(join(frames, "list.txt"), `${list}\nfile '${stamps.at(-1)[0]}'\n`);
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(frames, "list.txt"),
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p", "-r", "24", join(out, `electron-${tag}.mp4`)]);
    }
    rmSync(frames, { recursive: true, force: true });
    log("electron-quit", { tag, pid: child.pid, exit: child.exitCode, signal: child.signalCode, frames: stamps.length });
  };
  return {
    measure, quit, snap: name => page.screenshot({ path: join(out, `electron-${tag}-${name}.png`) }),
    toggle: async id => { await page.locator(`#notifications-${id} [role=switch]`).click(); await delay(300); },
    test: async () => { await page.locator("#notifications-test button").click(); await delay(2000); },
  };
}

// ---- The bare Rune binary, in front so the system's accessibility tree is complete, driven by its inspector.
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
async function openRune(tag, size) {
  // No `--theme` unless NOTIFY_THEME=dark: the window reads the Mac's appearance, as Electron's System does.
  const theme = env0.NOTIFY_THEME === "dark" ? ["--theme", "dark"] : [];
  const child = spawn(rune, ["--inspect-socket", "stdin", "--size", `${size[0]}x${size[1]}`, ...theme], {
    env: { ...env0, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: runeState, EFFORT_RUNE_APPS: join(stage, "apps") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  opened.add(child);
  child.stderr.on("data", d => writeFileSync(join(out, `rune-${tag}.log`), d, { flag: "a" }));
  child.stdin.on("error", () => {});
  log("rune-started", { tag, pid: child.pid, sha256: sha(rune), state: runeState });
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
  const click = async key => {
    for (let attempt = 0; ; attempt++) {
      const t = await tree();
      try { await rpc("action", { revision: t.revision, key, action: "click", awaitFrame: true }); break; }
      catch (error) { if (attempt > 8 || !error.message.includes("stale tree revision")) throw error; await delay(80); }
    }
    await delay(300);
  };
  const file = join(runeState, "client-settings.json");
  const measure = async () => {
    const t = await tree();
    const r = key => t.tree.elements.find(e => e.key === key)?.rect?.map(v => +v.toFixed(2)) ?? null;
    const n = key => t.nodes.find(x => x.key === key);
    const saved = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    const client = saved["rex-effort:client-settings"] ?? {};
    const has = (key, state) => n(key)?.states?.includes(state) ?? null;
    return {
      window: size,
      group: r("notifications-group"),
      rows: Object.fromEntries([...Object.keys(SWITCHES), "test"].map(id => [id, r(`notifications-${id}-row`)])),
      switches: Object.fromEntries(Object.keys(SWITCHES).map(id => [id, {
        rect: r(`notifications-${id}`), checked: has(`notifications-${id}`, "checked"),
        disabled: has(`notifications-${id}`, "disabled"), rowDisabled: has(`notifications-${id}-row`, "disabled") ?? false }])),
      test: r("notifications-test"),
      ax: [...Object.keys(SWITCHES), "test"].map(id => n(`notifications-${id}`)).filter(Boolean)
        .map(x => ({ key: x.key, role: x.role, name: x.name, description: x.description, states: x.states, actions: x.actions })),
      saved: Object.fromEntries(KEYS.map(k => [k, client[k] ?? null])),
    };
  };
  await rpc("hello");
  await rpc("record.start", { path: join(out, `rune-${tag}.mp4`), fps: 24, maxDuration: 120 });
  await until("Rune's settings button", async () => (await tree()).nodes.some(n => n.key === "settings"));
  await click("settings");
  await click("settings-section-notifications");
  await until("Rune's Notifications page", async () => (await tree()).nodes.some(n => n.key === "notifications-test"));
  // A receipt for the trusted AX collector: this exact PID and binary, and the page's control IDs.
  // With NOTIFY_AX_WAIT set, the first window waits here, in front, until `<out>/continue` exists.
  const receipt = join(out, `rune-${tag}-receipt.json`);
  writeFileSync(receipt, JSON.stringify({ pid: child.pid, binary: rune, sha256: sha(rune), state: runeState, ids: (await tree()).nodes
    .filter(n => n.key?.startsWith("notifications-") && n.actions?.length).map(n => n.key) }, null, 1));
  log("receipt", { tag, pid: child.pid, receipt });
  if (env0.NOTIFY_AX_WAIT && tag === "first") {
    await until("the AX collector's continue", () => existsSync(join(out, "continue")), 600000);
    rmSync(join(out, "continue"));
  }
  const quit = async () => {
    await rpc("record.stop").catch(e => log("record-stop", { message: e.message }));
    const asked = rpc("quit", { confirm: true }).then(() => null, e => e.message);
    await until("Rune quitting", () => child.exitCode !== null || child.signalCode !== null, 15000);
    log("rune-quit", { tag, pid: child.pid, exit: child.exitCode, signal: child.signalCode, reply: await Promise.race([asked, delay(0).then(() => "none")]) });
    assert.ok(child.exitCode === 0 && child.signalCode === null, "Rune quit cleanly");
  };
  return {
    pid: child.pid, measure, quit,
    snap: async name => {
      const raw = join(stage, `snap-382-notify-${tag}-${name}.png`);
      await rpc("snap", { path: raw });
      execFileSync("sips", ["-s", "format", "png", "-Z", "1280", raw, "--out", join(out, `rune-${tag}-${name}.png`)], { stdio: "ignore" });
      rmSync(raw, { force: true });
    },
    toggle: id => click(`notifications-${id}`),
    test: async () => { await click("notifications-test"); await delay(2000); },
  };
}

async function steps(client, open) {
  let w = await open("first");
  record(client, "open", await w.measure());
  await w.snap("open");
  await w.toggle("notifyDone");
  record(client, "done-off", await w.measure());
  await w.toggle("enabled");
  record(client, "all-off", await w.measure());
  await w.snap("all-off");
  if (env0.NOTIFY_TEST === "1") {
    await w.test();
    record(client, "test", await w.measure());
    await w.snap("test");
  }
  await w.quit();
  w = await open("relaunch");
  record(client, "relaunch", await w.measure());
  await w.snap("relaunch");
  await w.toggle("enabled");
  await w.toggle("notifyDone");
  record(client, "restored", await w.measure());
  await w.quit();
}

try {
  await steps("electron", openElectron);
  await steps("rune", tag => openRune(tag, results.electron.open.window));
} finally {
  for (const child of opened) {
    if (child.exitCode === null && child.signalCode === null) { child.kill(); log("killed-after-error", { pid: child.pid }); }
  }
  const after = { user: userState(), front: front(), pasteboard: pasteboard() };
  if (after.front !== before.front && before.front) {
    execFileSync("osascript", ["-e", `tell application id "${before.front}" to activate`], { stdio: "ignore" });
    after.frontRestored = front();
  }
  log("after", { ...after, userUnchanged: JSON.stringify(after.user) === JSON.stringify(before.user),
    pasteboardUnchanged: after.pasteboard === before.pasteboard, evidence: readdirSync(out).length });
  // Per step: the same checked and disabled states, saved values and control sizes in both clients.
  const size = r => r && r.slice(2).map(Math.round).join("x");
  const parity = Object.keys(results.electron).map(step => {
    const [e, r] = [results.electron[step], results.rune[step]];
    const states = m => m && Object.fromEntries(Object.entries(m.switches).map(([id, s]) => [id, [s.checked, s.disabled, s.rowDisabled]]));
    const sizes = m => m && { ...Object.fromEntries(Object.entries(m.switches).map(([id, s]) => [id, size(s.rect)])), test: size(m.test) };
    const rows = m => m && Object.fromEntries(Object.entries(m.rows).map(([id, x]) => [id, size(x)]));
    const fields = r && { states: [states(e), states(r)], saved: [e.saved, r.saved], sizes: [sizes(e), sizes(r)] };
    const same = !!fields && Object.values(fields).every(([a, b]) => JSON.stringify(a) === JSON.stringify(b));
    return { step, same, ...fields, near: { rows: [rows(e), rows(r)], group: [size(e.group), size(r?.group)] } };
  });
  log("parity", { all: parity.every(p => p.same), steps: parity });
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
}
