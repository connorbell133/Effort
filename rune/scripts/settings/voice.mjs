// The EFT-382 paired Settings → Voice proof on a dogfood stage (scripts/dogfood/stage.sh): the same steps in a
// disposable Electron (test bundle ID, private profile, over CDP) and the bare Rune binary (private
// EFFORT_RUNE_STATE, the stage's apps for the dictation helper, its inspector), each recorded. Before each client
// the stage's own global burst.json selects an Ollama model that is not installed, so both open on the missing
// state; then the options, Refresh models, and Whisper picked, which each client saves through the stage's owner.
// Each step logs the page's rects, its status and the saved selection; the select is also opened by keyboard
// and closed with Escape. Last, Appearance and Notifications (which share SettingsGroup with Voice) are captured
// beside Electron. VOICE_THEME=dark draws both dark (Electron's System mode emulated dark over CDP, Rune
// --theme dark), as the Notifications driver does. The helper asks this Mac's Ollama what is
// installed (read only); nothing is pulled, the microphone is never opened, and ~/.rex-effort is never read.
// Hold mac-live-slot. Source the stage's env.sh:
//
//   VOICE_RUNE=/abs/effort-rune VOICE_PLAYWRIGHT=/abs/dir-with-playwright-core \
//     VOICE_CDP_PORT=N VOICE_BRIDGE_PORT=N node scripts/settings/voice.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const env0 = process.env;
const { DOGFOOD_STAGE: stage, DOGFOOD_ELECTRON: electronApp, VOICE_RUNE: rune, REX_EFFORT_HOME: home } = env0;
assert.match(stage ?? "", /^\/private\/tmp\/eft368\.[^/]+$/);
assert.equal(home, join(stage, "config"), "REX_EFFORT_HOME is the stage's own");
assert.ok(rune?.startsWith("/") && existsSync(rune), "VOICE_RUNE: the bare binary built from this tree");
const cdpPort = Number(env0.VOICE_CDP_PORT), bridgePort = Number(env0.VOICE_BRIDGE_PORT);
for (const p of [cdpPort, bridgePort]) assert.ok(p > 1024 && p !== 5199, `port ${p}`);
const out = join(stage, "evidence-382-voice");
const runeState = join(stage, "rune-state-382-voice");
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
const require = createRequire(join(env0.VOICE_PLAYWRIGHT ?? "/nonexistent", "package.json"));
const { chromium } = require("playwright-core");

// The stage's global settings, which both clients' owner reads and writes: never the user's.
const burst = join(home, "burst.json");
const MISSING = "ollama/eft382-missing:latest";
const selection = () => JSON.parse(readFileSync(burst, "utf8")).dictation_model ?? null;
const seed = model => writeFileSync(burst, JSON.stringify({ ...JSON.parse(readFileSync(burst, "utf8")), dictation_model: model }, null, 2) + "\n");
const userBurst = join(env0.HOME, ".rex-effort/burst.json");
const userState = () => existsSync(userBurst) ? `${statSync(userBurst).mtimeMs} ${sha(userBurst)}` : "absent";
const front = () => execFileSync("lsappinfo", ["info", "-only", "bundleid", execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim()], { encoding: "utf8" })
  .match(/(?:bundleID|"CFBundleIdentifier")="([^"]+)"/)?.[1] ?? null;
const pasteboard = () => createHash("sha256").update(execFileSync("pbpaste", { encoding: "buffer" })).digest("hex");
const before = { user: userState(), front: front(), pasteboard: pasteboard(), stageSelection: existsSync(burst) ? selection() : null };
log("before", before);

const results = { electron: {}, rune: {} };
const opened = new Set();
const record = (client, step, m) => { results[client][step] = { ...m, saved: selection() }; log("step", { client, step, ...results[client][step] }); };
const WHISPER = "Whisper small.en (default)";

// ---- Electron, over CDP: the shared renderer in its desktop shell, on its own profile.
async function openElectron() {
  const env = { ...env0, REX_EFFORT_USER_DATA: join(stage, "electron-profile-382-voice"), REX_EFFORT_HTTP_PORT: String(bridgePort) };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(join(electronApp, "Contents/MacOS/Effort"), [`--remote-debugging-port=${cdpPort}`],
    { env, stdio: "ignore", detached: true });
  opened.add(child);
  log("electron-started", { pid: child.pid });
  const browser = await until("Electron's CDP", () => chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`).catch(() => null));
  const page = await until("Electron's window", () => browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith("file:")));
  await page.waitForLoadState("domcontentloaded");
  const frames = join(out, "electron-frames");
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
  if (env0.VOICE_THEME === "dark") await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => { location.hash = "#/settings/voice"; });
  const trigger = page.locator('[aria-label="Transcription model"]');
  await until("Electron's Voice page", () => trigger.count());
  const measure = () => page.evaluate(() => {
    const r = el => { const b = el?.getBoundingClientRect(); return b && b.width > 0 ? [b.x, b.y, b.width, b.height].map(v => +v.toFixed(2)) : null; };
    const select = document.querySelector('[aria-label="Transcription model"]');
    const row = select?.closest("[data-slot=settings-row]");
    const refresh = [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "Refresh models");
    const disabled = el => !!el && (el.disabled || el.hasAttribute("data-disabled") || el.getAttribute("aria-disabled") === "true");
    return {
      window: [innerWidth, innerHeight],
      status: (row?.querySelector("[role=status]")?.innerText ?? "").split("\n").filter(Boolean).join(" "),
      selected: select?.textContent.trim(), selectDisabled: disabled(select), refreshDisabled: disabled(refresh),
      refresh: r(refresh), select: r(select), row: r(row),
      // Only an open popup's options: a closed select keeps its items in the DOM, hidden.
      options: [...document.querySelectorAll("[role=option]")].filter(o => o.checkVisibility())
        .map(o => ({ name: o.textContent.trim(), disabled: o.getAttribute("aria-disabled") === "true" || o.hasAttribute("data-disabled") })),
      expanded: select?.getAttribute("aria-expanded") === "true",
      focused: document.activeElement === select ? "voice-model" : document.activeElement?.getAttribute("role") === "option" ? "option" : document.activeElement?.tagName ?? null,
    };
  });
  const settled = () => until("Electron's models", async () => { const m = await measure(); return !m.status.startsWith("Checking local models") && m; });
  const quit = async () => {
    await cdp.send("Page.stopScreencast").catch(() => {});
    await browser.close().catch(() => {});
    process.kill(child.pid, "SIGTERM");
    await until("Electron quitting", () => child.exitCode !== null || child.signalCode !== null, 20000);
    if (stamps.length > 1) {
      const list = stamps.map(([file, t], i) => `file '${file}'\nduration ${Math.max(0.01, (stamps[i + 1]?.[1] ?? t + 1) - t).toFixed(3)}`).join("\n");
      writeFileSync(join(frames, "list.txt"), `${list}\nfile '${stamps.at(-1)[0]}'\n`);
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(frames, "list.txt"),
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p", "-r", "24", join(out, "electron.mp4")]);
    }
    rmSync(frames, { recursive: true, force: true });
    log("electron-quit", { pid: child.pid, exit: child.exitCode, signal: child.signalCode, frames: stamps.length });
  };
  return {
    measure, settled, quit, snap: name => page.screenshot({ path: join(out, `electron-${name}.png`) }),
    options: async () => { await trigger.click(); await delay(300); },
    escape: async () => { await page.keyboard.press("Escape"); await delay(250); },
    refresh: async () => { await page.getByRole("button", { name: "Refresh models" }).click(); await delay(150); },
    whisper: async () => { await trigger.click(); await delay(250); await page.getByRole("option", { name: WHISPER, exact: true }).click(); },
    keyOpen: async () => { await trigger.focus(); await page.keyboard.press("Space"); await delay(300); },
    // The pages that share SettingsGroup with Voice, unchanged beside it: their groups' rects.
    page: async name => {
      await page.evaluate(n => { location.hash = n === "appearance" ? "#/settings" : `#/settings/${n}`; }, name);
      await until(`Electron's ${name} page`, () => page.locator(name === "appearance" ? '[aria-label="Follow the system appearance"]' : "#notifications-test").count());
      await delay(500);
      return page.evaluate(() => [...document.querySelectorAll("[data-slot=settings-group]")].filter(g => g.checkVisibility())
        .map(g => { const b = g.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(v => +v.toFixed(2)); }));
    },
  };
}

// ---- The bare Rune binary, in front so the system's accessibility tree is complete, driven by its inspector.
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
async function openRune(size) {
  const theme = env0.VOICE_THEME === "dark" ? ["--theme", "dark"] : [];
  const child = spawn(rune, ["--inspect-socket", "stdin", "--size", `${size[0]}x${size[1]}`, ...theme], {
    env: { ...env0, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: runeState, EFFORT_RUNE_APPS: join(stage, "apps") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  opened.add(child);
  child.stderr.on("data", d => writeFileSync(join(out, "rune.log"), d, { flag: "a" }));
  child.stdin.on("error", () => {});
  log("rune-started", { pid: child.pid, sha256: sha(rune), state: runeState });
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
  const measure = async () => {
    const t = await tree();
    const r = key => t.tree.elements.find(e => e.key === key)?.rect?.map(v => +v.toFixed(2)) ?? null;
    const n = key => t.nodes.find(x => x.key === key);
    const off = key => !!n(key)?.states?.includes("disabled");
    return {
      window: size,
      status: n("voice-model-status")?.name ?? "",
      selected: n("voice-model")?.description?.match(/now (.+?)\. /)?.[1], selectDisabled: off("voice-model"), refreshDisabled: off("voice-refresh"),
      refresh: r("voice-refresh"), select: r("voice-model"), row: r("voice-model-row"),
      options: t.nodes.filter(x => x.key?.startsWith("voice-model-option:")).map(x => ({ name: x.name, disabled: !!x.states?.includes("disabled") })),
      expanded: !!n("voice-model")?.states?.includes("expanded"),
      focused: (k => k === "voice-model" ? k : k?.startsWith("voice-model-option:") ? "option" : k ?? null)(t.nodes.find(x => x.states?.includes("focused"))?.key),
      optionsAx: t.nodes.filter(x => x.key?.startsWith("voice-model-option:"))
        .map(x => ({ key: x.key, role: x.role, name: x.name, description: x.description, states: x.states, actions: x.actions })),
      ax: ["settings-section-voice", "voice-refresh", "voice-model", "voice-model-status"].map(n).filter(Boolean)
        .map(x => ({ key: x.key, role: x.role, name: x.name, description: x.description, states: x.states, actions: x.actions })),
    };
  };
  const settled = () => until("Rune's models", async () => { const m = await measure(); return !m.status.startsWith("Checking local models") && m; });
  await rpc("hello");
  await rpc("record.start", { path: join(out, "rune.mp4"), fps: 24, maxDuration: 120 });
  await until("Rune's settings button", async () => (await tree()).nodes.some(n => n.key === "settings"));
  await click("settings");
  await click("settings-section-voice");
  await until("Rune's Voice page", async () => (await tree()).nodes.some(n => n.key === "voice-model"));
  // A receipt for the trusted AX collector: this exact PID and binary, and the page's control IDs.
  // With VOICE_AX_WAIT set, the window waits here, in front, until `<out>/continue` exists.
  const receipt = join(out, "rune-receipt.json");
  writeFileSync(receipt, JSON.stringify({ pid: child.pid, binary: rune, sha256: sha(rune), state: runeState, ids: (await tree()).nodes
    .filter(n => (n.key?.startsWith("voice-") || n.key === "settings-section-voice") && (n.actions?.length || n.role === "status")).map(n => n.key) }, null, 1));
  log("receipt", { pid: child.pid, receipt });
  if (env0.VOICE_AX_WAIT) {
    await until("the AX collector's continue", () => existsSync(join(out, "continue")), 600000);
    rmSync(join(out, "continue"));
  }
  const quit = async () => {
    await rpc("record.stop").catch(e => log("record-stop", { message: e.message }));
    const asked = rpc("quit", { confirm: true }).then(() => null, e => e.message);
    await until("Rune quitting", () => child.exitCode !== null || child.signalCode !== null, 15000);
    log("rune-quit", { pid: child.pid, exit: child.exitCode, signal: child.signalCode, reply: await Promise.race([asked, delay(0).then(() => "none")]) });
    assert.ok(child.exitCode === 0 && child.signalCode === null, "Rune quit cleanly");
  };
  return {
    measure, settled, quit,
    snap: async name => {
      const raw = join(stage, `snap-382-voice-${name}.png`);
      await rpc("snap", { path: raw });
      execFileSync("sips", ["-s", "format", "png", "-Z", "1280", raw, "--out", join(out, `rune-${name}.png`)], { stdio: "ignore" });
      rmSync(raw, { force: true });
    },
    options: () => click("voice-model"),
    escape: async () => { await input({ type: "key", name: "Escape" }); await delay(250); },
    refresh: () => click("voice-refresh"),
    whisper: async () => { await click("voice-model"); await click("voice-model-option:whisper"); },
    keyOpen: async () => {
      await input({ focus_key: "voice-model" });
      await input({ type: "key", name: " " });
      await delay(300);
      // The open options' own receipt, for native AX while they show.
      if (env0.VOICE_AX_WAIT) {
        const t = await tree();
        const receipt = join(out, "rune-options-receipt.json");
        writeFileSync(receipt, JSON.stringify({ pid: child.pid, binary: rune, sha256: sha(rune), ids: t.nodes
          .filter(n => n.key?.startsWith("voice-model")).map(n => n.key) }, null, 1));
        log("options-receipt", { pid: child.pid, receipt });
        await until("the AX collector's continue-options", () => existsSync(join(out, "continue-options")), 600000);
        rmSync(join(out, "continue-options"));
      }
    },
    page: async name => {
      await click(`settings-section-${name}`);
      await until(`Rune's ${name} page`, async () => (await tree()).nodes.some(n => n.key === (name === "appearance" ? "appearance-mode-system" : "notifications-test")));
      await delay(500);
      // Appearance's Theme tiles are a group keyed appearance-theme, not a SettingsGroup card.
      return (await tree()).tree.elements
        .filter(e => e.key === "appearance-theme" || (e.key?.endsWith("-group") && !e.key.startsWith("settings-nav")))
        .map(e => e.rect.map(v => +v.toFixed(2))).sort((a, b) => a[1] - b[1]);
    },
  };
}

async function steps(client, open) {
  seed(MISSING);
  const w = await open();
  record(client, "open", await w.settled());
  await w.snap("open");
  await w.options();
  record(client, "options", await w.measure());
  await w.snap("options");
  await w.escape();
  await w.refresh();
  record(client, "refreshed", await w.settled());
  // The keyboard: Space opens the options, Escape closes them and leaves focus on the select, Settings open.
  await w.keyOpen();
  record(client, "keyboard-open", await w.measure());
  await w.snap("keyboard-open");
  await w.escape();
  record(client, "keyboard-escape", await w.measure());
  await w.whisper();
  await until(`${client}'s saved Whisper`, () => selection() === "whisper");
  record(client, "whisper", await w.settled());
  await w.snap("whisper");
  for (const name of ["appearance", "notifications"]) {
    results[client][`page-${name}`] = { groups: await w.page(name) };
    log("page", { client, name, groups: results[client][`page-${name}`].groups });
    await w.snap(name);
  }
  await w.quit();
}

try {
  await steps("electron", openElectron);
  await steps("rune", () => openRune(results.electron.open.window));
} finally {
  for (const child of opened) {
    if (child.exitCode === null && child.signalCode === null) { child.kill(); log("killed-after-error", { pid: child.pid }); }
  }
  const after = { user: userState(), front: front(), pasteboard: pasteboard() };
  if (after.front !== before.front && before.front) {
    execFileSync("osascript", ["-e", `tell application id "${before.front}" to activate`], { stdio: "ignore" });
    after.frontRestored = front();
  }
  log("after", { ...after, userUnchanged: after.user === before.user, pasteboardUnchanged: after.pasteboard === before.pasteboard,
    evidence: readdirSync(out).length });
  // Per step: the same status, selection, saved value, options and control sizes in both clients.
  const size = r => r && r.slice(2).map(Math.round).join("x");
  const groups = ["appearance", "notifications"].map(name => {
    const [e, r] = [results.electron[`page-${name}`]?.groups, results.rune[`page-${name}`]?.groups];
    return { name, electron: e?.map(size), rune: r?.map(size), same: JSON.stringify(e?.map(size)) === JSON.stringify(r?.map(size)) };
  });
  log("shared-groups", { groups });
  const parity = Object.keys(results.electron).filter(step => !step.startsWith("page-")).map(step => {
    const [e, r] = [results.electron[step], results.rune[step]];
    // While the options are open Rune's modal makes the page behind it inert, so its status leaves the tree: the
    // status is compared with them closed, and the options only while open.
    const open = e.expanded || r?.expanded;
    const fields = r && {
      ...(open ? { options: [e.options, r.options] } : { status: [e.status, r.status] }),
      // Focus is a keyboard contract (Space opens the options, Escape gives the select focus back), compared where
      // the keyboard drives it; after a pointer step it is logged below instead.
      ...(step.startsWith("keyboard") ? { focused: [e.focused, r.focused] } : {}),
      selected: [e.selected, r.selected], saved: [e.saved, r.saved], expanded: [e.expanded, r.expanded],
      disabled: [[e.selectDisabled, e.refreshDisabled], [r.selectDisabled, r.refreshDisabled]],
      refresh: [size(e.refresh), size(r.refresh)], select: [size(e.select), size(r.select)], row: [size(e.row), size(r.row)],
    };
    const same = !!fields && Object.values(fields).every(([a, b]) => JSON.stringify(a) === JSON.stringify(b));
    return { step, same, ...fields };
  });
  log("parity", { all: parity.every(p => p.same), steps: parity });
  // After a pointer step Electron's page lets focus fall to the document (BODY or the page's DIV) as the control it
  // pressed is disabled while it loads; Rune keeps it on the control. Neither draws a ring then.
  log("pointer-focus", { steps: Object.keys(results.electron).filter(s => !s.startsWith("page-") && !s.startsWith("keyboard"))
    .map(step => ({ step, electron: results.electron[step]?.focused, rune: results.rune[step]?.focused })) });
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
}
