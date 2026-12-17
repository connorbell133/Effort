// The EFT-382 paired Settings → Appearance proof on a dogfood stage (scripts/dogfood/stage.sh): the same
// steps in a disposable Electron (test bundle ID, private profile, over CDP) and the bare Rune binary (private
// EFFORT_RUNE_STATE, its inspector), each recorded: Settings opens on Appearance; Light, Dark; chat width Wide;
// interface size 18; a monospace family typed and applied, then a refused one; Font smoothing off under
// Advanced; a clean quit and relaunch on the same profile or state that restores them; then every reset.
// Each step logs the page's rects and the saved values. Hold mac-live-slot. Source the stage's env.sh:
//
//   APPEARANCE_RUNE=/abs/effort-rune APPEARANCE_PLAYWRIGHT=/abs/dir-with-playwright-core \
//     APPEARANCE_CDP_PORT=N APPEARANCE_BRIDGE_PORT=N node scripts/settings/appearance.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const env0 = process.env;
const { DOGFOOD_STAGE: stage, DOGFOOD_ELECTRON: electronApp, APPEARANCE_RUNE: rune } = env0;
assert.match(stage ?? "", /^\/private\/tmp\/eft368\.[^/]+$/);
assert.ok(rune?.startsWith("/") && existsSync(rune), "APPEARANCE_RUNE: the bare binary built from this tree");
const cdpPort = Number(env0.APPEARANCE_CDP_PORT), bridgePort = Number(env0.APPEARANCE_BRIDGE_PORT);
for (const p of [cdpPort, bridgePort]) assert.ok(p > 1024 && p !== 5199, `port ${p}`);
const out = join(stage, "evidence-382");
const runeState = join(stage, "rune-state-382");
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
const require = createRequire(join(env0.APPEARANCE_PLAYWRIGHT ?? "/nonexistent", "package.json"));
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
const MODES = { system: "Follow the system appearance", light: "Use light mode", dark: "Use dark mode" };
const MONO = "Courier New";

// ---- Electron, over CDP: the shared renderer in its desktop shell, on its own profile.
async function openElectron(tag) {
  const env = { ...env0, REX_EFFORT_USER_DATA: join(stage, "electron-profile-382"), REX_EFFORT_HTTP_PORT: String(bridgePort) };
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
  await page.evaluate(() => { location.hash = "#/settings"; });
  await until("Electron's Appearance page", () => page.locator(`[aria-label="${MODES.system}"]`).count());
  await delay(400);
  const measure = () => page.evaluate(([modes]) => {
    const r = el => { const b = el?.getBoundingClientRect(); return b && b.width > 0 ? [b.x, b.y, b.width, b.height].map(v => +v.toFixed(2)) : null; };
    const q = sel => document.querySelector(sel);
    const label = l => q(`[aria-label="${l}"]`);
    const ls = k => localStorage.getItem(k);
    const client = JSON.parse(ls("rex-effort:client-settings") ?? "{}");
    const status = [...document.querySelectorAll("[role=status]")].map(s => s.textContent).filter(t => t.startsWith("Not applied"));
    const groups = [...document.querySelectorAll("[data-slot=settings-group]")];
    return {
      window: [innerWidth, innerHeight],
      dark: document.documentElement.classList.contains("dark"),
      pressed: Object.entries(modes).filter(([, l]) => label(l)?.getAttribute("aria-pressed") === "true").map(([m]) => m),
      tiles: Object.keys(modes).map(m => r(label(modes[m]))),
      interfaceGroup: r(groups[1]), typographyGroup: r(groups[2]),
      chatWidth: r(label("Chat width")), chatWidthValue: label("Chat width")?.textContent,
      sansFamily: r(label("Interface font family")), sansSize: r(label("Interface font size")),
      codeFamily: r(label("Monospace font family")), codeSize: r(label("Code font size")),
      lane: r(q(".chat-content-lane")), rootFont: getComputedStyle(document.documentElement).fontSize,
      monoFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim(),
      smoothing: label("Font smoothing")?.getAttribute("aria-checked") ?? null, status,
      saved: { mode: ls("rex-effort:theme-appearance-mode"), chatWidth: client.chatWidth ?? null, fontFamilyCode: client.fontFamilyCode ?? null,
        fontSizeInterface: client.fontSizeInterface ?? null, fontSmoothing: client.fontSmoothing ?? null },
    };
  }, [MODES]);
  const pick = async (trigger, option) => {
    await page.locator(`[aria-label="${trigger}"]`).click(); await delay(250);
    await page.getByRole("option", { name: option, exact: true }).click(); await delay(300);
  };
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
    mode: async m => { await page.locator(`[aria-label="${MODES[m]}"]`).click(); await delay(300); },
    chatWidth: v => pick("Chat width", v),
    sansSize: px => pick("Interface font size", `${px} px`),
    codeFamily: async text => {
      const f = page.locator('[aria-label="Monospace font family"]');
      await f.click(); await f.fill(""); await f.pressSequentially(text, { delay: 15 }); await delay(700);
    },
    escape: async () => { await page.keyboard.press("Escape"); await delay(200); },
    advanced: async () => { await page.getByRole("button", { name: "Advanced" }).click(); await delay(300); },
    smoothing: async () => { await page.locator('[aria-label="Font smoothing"]').click(); await delay(300); },
    reset: async l => { await page.locator(`[aria-label="${l}"]`).click(); await delay(300); },
  };
}

// ---- The bare Rune binary, in front so the system's accessibility tree is complete, driven by its inspector.
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
async function openRune(tag, size) {
  // No `--theme`: the window reads the Mac's appearance, as Electron's System does.
  const child = spawn(rune, ["--inspect-socket", "stdin", "--size", `${size[0]}x${size[1]}`], {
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
    const status = ["appearance-interface-font-problem", "appearance-code-font-problem"].map(n).filter(Boolean).map(x => x.name);
    return {
      window: size,
      pressed: ["system", "light", "dark"].filter(m => n(`appearance-mode-${m}`)?.states?.includes("checked")),
      tiles: ["system", "light", "dark"].map(m => r(`appearance-mode-${m}`)),
      interfaceGroup: r("appearance-interface-group"), typographyGroup: r("appearance-typography-group"),
      chatWidth: r("appearance-chat-width"), chatWidthValue: n("appearance-chat-width")?.description?.match(/now (\w+)/)?.[1],
      sansFamily: r("appearance-interface-font-family"), sansSize: r("appearance-interface-font-size"),
      codeFamily: r("appearance-code-font-family"), codeSize: r("appearance-code-font-size"),
      smoothing: n("appearance-font-smoothing") ? String(n("appearance-font-smoothing").states?.includes("checked")) : null, status,
      ax: ["appearance-mode-dark", "appearance-chat-width", "appearance-code-font-family", "appearance-font-smoothing"]
        .map(n).filter(Boolean).map(x => ({ key: x.key, role: x.role, name: x.name, description: x.description, states: x.states, actions: x.actions })),
      saved: { mode: saved["rex-effort:theme-appearance-mode"] ?? null, chatWidth: client.chatWidth ?? null, fontFamilyCode: client.fontFamilyCode ?? null,
        fontSizeInterface: client.fontSizeInterface ?? null, fontSmoothing: client.fontSmoothing ?? null },
    };
  };
  await rpc("hello");
  await rpc("record.start", { path: join(out, `rune-${tag}.mp4`), fps: 24, maxDuration: 120 });
  await until("Rune's settings button", async () => (await tree()).nodes.some(n => n.key === "settings"));
  await click("settings");
  await until("Rune's Appearance page", async () => (await tree()).nodes.some(n => n.key === "appearance-mode-system"));
  // A receipt for the trusted AX collector: this exact PID and binary, and the page's control IDs.
  // With APPEARANCE_AX_WAIT set, the first window waits here, in front, until `<out>/continue` exists.
  const receipt = join(out, `rune-${tag}-receipt.json`);
  writeFileSync(receipt, JSON.stringify({ pid: child.pid, binary: rune, sha256: sha(rune), state: runeState, ids: (await tree()).nodes
    .filter(n => n.key?.startsWith("appearance-") && n.actions?.length).map(n => n.key) }, null, 1));
  log("receipt", { tag, pid: child.pid, receipt });
  if (env0.APPEARANCE_AX_WAIT && tag === "first") {
    await until("the AX collector's continue", () => existsSync(join(out, "continue")), 600000);
    rmSync(join(out, "continue"));
  }
  const pick = async (trigger, value) => { await click(trigger); await click(`${trigger}-option:${value}`); };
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
      const raw = join(stage, `snap-382-${tag}-${name}.png`);
      await rpc("snap", { path: raw });
      execFileSync("sips", ["-s", "format", "png", "-Z", "1280", raw, "--out", join(out, `rune-${tag}-${name}.png`)], { stdio: "ignore" });
      rmSync(raw, { force: true });
    },
    mode: m => click(`appearance-mode-${m}`),
    chatWidth: v => pick("appearance-chat-width", v.toLowerCase()),
    sansSize: px => pick("appearance-interface-font-size", String(px)),
    codeFamily: async text => {
      const key = "appearance-code-font-family";
      await input({ focus_key: key });
      const now = (await tree()).nodes.find(n => n.key === key)?.value ?? "";
      for (let i = 0; i < now.length + 2; i++) await input({ type: "key", name: "Backspace" });
      await input({ type: "type", text, every: 0.015 });
      await delay(700);
    },
    escape: async () => { await input({ type: "key", name: "Escape" }); await delay(200); },
    advanced: () => click("appearance-advanced"),
    smoothing: () => click("appearance-font-smoothing"),
    reset: key => click(key),
  };
}

const RESETS = {
  electron: ["Reset chat width to default", "Reset interface font to default", "Reset monospace font to default", "Reset font smoothing to default"],
  rune: ["appearance-chat-width-reset", "appearance-interface-font-reset", "appearance-code-font-reset", "appearance-font-smoothing-reset"],
};

async function steps(client, open) {
  let w = await open("first");
  record(client, "open", await w.measure());
  await w.snap("open");
  await w.mode("light");
  record(client, "light", await w.measure());
  await w.snap("light");
  await w.mode("dark");
  await w.chatWidth("Wide");
  await w.sansSize(18);
  record(client, "wide-18", await w.measure());
  await w.codeFamily(MONO);
  record(client, "mono-typed", await w.measure());
  await w.codeFamily("Nope Sans");
  record(client, "mono-refused", await w.measure());
  await w.snap("refused");
  await w.escape();
  await w.advanced();
  await w.smoothing();
  record(client, "smoothing-off", await w.measure());
  await w.snap("changed");
  await w.quit();
  w = await open("relaunch");
  await w.advanced();
  record(client, "relaunch", await w.measure());
  await w.snap("relaunch");
  for (const reset of RESETS[client]) await w.reset(reset);
  await w.mode("system");
  record(client, "reset", await w.measure());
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
  // Per step: the same pressed tile, saved values and control sizes in both clients.
  // Rune's rects are in laid-out points: the interface size zooms the window by size / 16, where
  // Electron grows only what is sized in rem. The controls are rem-sized, so they compare scaled.
  const size = (r, k = 1) => r && r.slice(2).map(v => Math.round(v * k)).join("x");
  const parity = Object.keys(results.electron).map(step => {
    const [e, r] = [results.electron[step], results.rune[step]];
    const k = (r?.saved.fontSizeInterface ?? 16) / 16;
    const fields = r && {
      pressed: [e.pressed, r.pressed], saved: [e.saved, r.saved], smoothing: [e.smoothing, r.smoothing], status: [e.status, r.status],
      chatWidth: [size(e.chatWidth), size(r.chatWidth, k)], sansSize: [size(e.sansSize), size(r.sansSize, k)],
      codeSize: [size(e.codeSize), size(r.codeSize, k)],
    };
    const near = { tile: [size(e.tiles[0]), size(r?.tiles[0], k)], sansFamily: [size(e.sansFamily), size(r?.sansFamily, k)] };
    const same = !!fields && Object.values(fields).every(([a, b]) => JSON.stringify(a) === JSON.stringify(b));
    return { step, same, ...fields, near };
  });
  log("parity", { all: parity.every(p => p.same), steps: parity });
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
}
