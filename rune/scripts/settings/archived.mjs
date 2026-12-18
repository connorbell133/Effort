// The EFT-382 paired Settings → Archived proof on a dogfood stage (scripts/dogfood/stage.sh): the same steps in a
// disposable Electron (test bundle ID, private profile, over CDP) and the bare Rune binary (private EFFORT_RUNE_STATE,
// its inspector), each recorded. First with nothing archived (`empty`); then the stage is seeded with synthetic
// archives: the stage effort's `helper` (profile, task, a report, PRs: #12 in two repositories, one listed twice, and a
// non-web address) and `shell` (a saved screen), and a closed effort's `old`. Then `populated`, and `open`: Open on
// `helper`, which shows its recorded chat read-only in both clients. Each step
// logs the sections', rows' and controls' rects and text from both, and the seed is removed at the end, also after a
// failure (ARCHIVED_UNSEED=1 only removes it). Both draw ARCHIVED_THEME, else the Mac's appearance. Nothing outside the
// stage is read or written.
// Hold mac-live-slot. Source the stage's env.sh:
//
//   ARCHIVED_RUNE=/abs/effort-rune ARCHIVED_PLAYWRIGHT=/abs/dir-with-playwright-core \
//     ARCHIVED_CDP_PORT=N ARCHIVED_BRIDGE_PORT=N node scripts/settings/archived.mjs
//
// With ARCHIVED_AX_WAIT set, Rune's populated window writes a receipt (PID, binary, control IDs) and waits, in front,
// until `<out>/continue` exists, for the trusted native AX collector.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const env0 = process.env;
const { DOGFOOD_STAGE: stage, DOGFOOD_ELECTRON: electronApp, DOGFOOD_EFFORT: effort, ARCHIVED_RUNE: rune } = env0;
assert.match(stage ?? "", /^\/private\/tmp\/eft368\.[^/]+$/);
assert.ok(rune?.startsWith("/") && existsSync(rune), "ARCHIVED_RUNE: the bare binary built from this tree");
const cdpPort = Number(env0.ARCHIVED_CDP_PORT), bridgePort = Number(env0.ARCHIVED_BRIDGE_PORT);
for (const p of [cdpPort, bridgePort]) assert.ok(p > 1024 && p !== 5199, `port ${p}`);
const out = join(stage, "evidence-382-archived");
const runeState = join(stage, "rune-state-382-archived");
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
const require = createRequire(join(env0.ARCHIVED_PLAYWRIGHT ?? "/nonexistent", "package.json"));
const { chromium } = require("playwright-core");
const front = () => execFileSync("lsappinfo", ["info", "-only", "bundleid", execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim()], { encoding: "utf8" })
  .match(/(?:bundleID|"CFBundleIdentifier")="([^"]+)"/)?.[1] ?? null;
const pasteboard = () => createHash("sha256").update(execFileSync("pbpaste", { encoding: "buffer" })).digest("hex");
const before = { front: front(), pasteboard: pasteboard() };
log("before", before);

// ---- The synthetic archives, written into the stage's own config and state only.
const closed = `Closed-${stage.split(".").at(-1)}`;
function seed() {
  const home = env0.REX_EFFORT_HOME, state = env0.REX_EFFORT_STATE;
  assert.ok(home.startsWith(stage) && state.startsWith(stage), "the stage's own config and state");
  const files = join(stage, "archived-files");
  mkdirSync(files, { recursive: true });
  const transcript = join(files, "helper.jsonl");
  const turn = (type, i, content) => JSON.stringify({ type, uuid: `seed-${i}`, sessionId: "seed", timestamp: `2026-12-13T09:5${i}:00.000Z`,
    message: type === "user" ? { role: "user", content } : { id: `m${i}`, role: "assistant", model: "claude-seed", content: [{ type: "text", text: content }] } });
  writeFileSync(transcript, [turn("user", 0, "Port the archive page."), turn("assistant", 1, "Done: Settings → Archived lists each effort's closed blocks.")].join("\n") + "\n");
  const report = join(files, "helper-report.md");
  writeFileSync(report, "# helper\n\nSettings → Archived ported. Synthetic report for the EFT-382 proof.\n");
  const screen = join(files, "shell-screen.txt");
  writeFileSync(screen, "$ make check\nall checks passed\n");
  const pr = (repo, n, state) => ({ repo, n, url: `https://github.com/${repo}/pull/${n}`, state });
  const helper = { name: "helper", role: "agent", profile: "ui", task: "Port the archive page", cwd: join(stage, "wt-a"),
    transcript, screen: null, kind: null, report, branch: "helper", closed_at: "2026-12-13T10:00:00.000Z",
    prs: [pr("o/atlas", 12, "merged"), pr("o/beacon", 12, "open"), pr("o/atlas", 12, "merged"), { repo: "o/atlas", n: 13, url: "file:///etc/hosts", state: "open" }] };
  const shell = { name: "shell", role: "shell", profile: null, task: "", cwd: join(stage, "wt-b"), transcript: null, screen,
    kind: null, report: null, prs: [], branch: null, closed_at: "2026-12-12T21:05:00.000Z" };
  const write = (path, value) => { writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 1)); renameSync(`${path}.tmp`, path); };
  const live = join(state, effort, "state.json");
  const current = existsSync(live) ? JSON.parse(readFileSync(live, "utf8")) : {};
  write(live, { ...current, archived: { ...current.archived, "block:seed-helper": helper, "block:seed-shell": shell } });
  mkdirSync(join(state, closed), { recursive: true });
  write(join(home, "efforts", `${closed}.json`), { session: closed, session_id: "session:00000000-0000-0000-0000-000000000000",
    orchestrator: null, recorder: null, roles: [] });
  write(join(state, closed, "state.json"), { archived: { "block:seed-old": { ...shell, name: "old", screen: null, closed_at: "2026-12-01T08:30:00.000Z" } } });
  log("seeded", { effort, closed, transcript, report, screen });
}

// Removes exactly what seed() wrote: the two archive entries, the closed effort's config and state, the three files.
function unseed() {
  const home = env0.REX_EFFORT_HOME, state = env0.REX_EFFORT_STATE;
  assert.ok(home === join(stage, "config") && state === join(stage, "state"), "the stage's own config and state");
  const live = join(state, effort, "state.json");
  if (existsSync(live)) {
    const current = JSON.parse(readFileSync(live, "utf8"));
    delete current.archived?.["block:seed-helper"];
    delete current.archived?.["block:seed-shell"];
    writeFileSync(`${live}.tmp`, JSON.stringify(current, null, 1));
    renameSync(`${live}.tmp`, live);
  }
  const files = join(stage, "archived-files");
  for (const f of [join(home, "efforts", `${closed}.json`), join(state, closed, "state.json"),
    ...["helper.jsonl", "helper-report.md", "shell-screen.txt"].map(n => join(files, n))]) rmSync(f, { force: true });
  for (const d of [join(state, closed), files]) if (existsSync(d)) rmdirSync(d);
  log("unseeded", { left: [join(state, closed), files, join(home, "efforts", `${closed}.json`)].filter(existsSync) });
}
if (env0.ARCHIVED_UNSEED === "1") { unseed(); process.exit(0); }

// Both clients draw the Mac's appearance, explicitly: CDP's Electron otherwise reports light.
const macDark = () => { try { return execFileSync("defaults", ["read", "-g", "AppleInterfaceStyle"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).includes("Dark"); } catch { return false; } };
const theme = env0.ARCHIVED_THEME ?? (macDark() ? "dark" : "light");
log("theme", { theme });

const results = { electron: {}, rune: {} };
const opened = new Set();
const record = (client, step, m) => { results[client][step] = m; log("step", { client, step, ...m }); };

// ---- Electron, over CDP: the shared renderer in its desktop shell, on its own profile.
async function openElectron(tag) {
  const env = { ...env0, REX_EFFORT_USER_DATA: join(stage, "electron-profile-382-archived"), REX_EFFORT_HTTP_PORT: String(bridgePort) };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(join(electronApp, "Contents/MacOS/Effort"), [`--remote-debugging-port=${cdpPort}`], { env, stdio: "ignore", detached: true });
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
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate(() => { location.hash = "#/settings/archived"; });
  await until("Electron's Archived page", () => page.evaluate(() =>
    !document.body.innerText.includes("Loading archived blocks") && /No archived blocks|Closed /.test(document.body.innerText)));
  await delay(400);
  const measure = () => page.evaluate(() => {
    const r = el => { const b = el?.getBoundingClientRect(); return b && b.width > 0 ? [b.x, b.y, b.width, b.height].map(v => +v.toFixed(2)) : null; };
    const sections = [...document.querySelectorAll("section")].filter(s => s.querySelector("[data-slot=settings-row]"));
    return {
      window: [innerWidth, innerHeight], url: location.hash,
      sections: sections.map(s => ({ title: s.querySelector("h2")?.textContent ?? null, rect: r(s.querySelector("[data-slot=settings-group]")),
        rows: [...s.querySelectorAll("[data-slot=settings-row]")].map(row => ({
          title: row.querySelector("h3")?.textContent ?? null, rect: r(row),
          description: [...row.querySelectorAll("p")].map(p => p.textContent).join(" | "),
          prs: [...row.querySelectorAll("a[href]")].map(a => ({ text: a.textContent, href: a.getAttribute("href"), rect: r(a) })),
          open: r([...row.querySelectorAll("button")].find(b => b.textContent.trim() === "Open")),
        })) })),
      composer: !!document.querySelector("[data-chat-composer], textarea"),
      chat: location.hash.startsWith("#/settings") ? null : document.querySelector("main")?.innerText.slice(0, 400) ?? null,
    };
  });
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
    open: async () => {
      const row = page.locator("[data-slot=settings-row]", { has: page.locator("h3", { hasText: /^helper$/ }) });
      await row.getByRole("button", { name: "Open" }).click();
      await until("the archived chat", () => page.evaluate(() => document.body.innerText.includes("Settings → Archived lists")));
      await delay(600);
    },
  };
}

// ---- The bare Rune binary, in front so the system's accessibility tree is complete, driven by its inspector.
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
async function openRune(tag, size) {
  const child = spawn(rune, ["--inspect-socket", "stdin", "--size", `${size[0]}x${size[1]}`, "--theme", theme], {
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
    const ax = t.nodes.filter(n => n.key?.startsWith("archived")).map(n => ({ key: n.key, role: n.role, name: n.name,
      description: n.description, states: n.states, actions: n.actions, rect: r(n.key) }));
    return { window: size, settings: t.nodes.some(n => n.key === "settings-page"), ax,
      groups: Object.fromEntries(ax.filter(n => n.key.startsWith("archived-effort:")).map(n => [n.key, r(`${n.key}-group`)])) };
  };
  await rpc("hello");
  await rpc("record.start", { path: join(out, `rune-${tag}.mp4`), fps: 24, maxDuration: 120 });
  await until("Rune's settings button", async () => (await tree()).nodes.some(n => n.key === "settings"));
  // The portfolio first, so the page asks every effort.
  await until("the stage's effort", async () => (await tree()).nodes.some(n => n.key?.startsWith("session:") && n.key.includes(effort)));
  await click("settings");
  await click("settings-section-archived");
  await until("Rune's Archived page", async () => (await tree()).nodes.some(n => n.key === "archived-empty" || n.key?.startsWith("archived-effort:")));
  await delay(400);
  if (tag === "populated") {
    const receipt = join(out, `rune-${tag}-receipt.json`);
    writeFileSync(receipt, JSON.stringify({ pid: child.pid, binary: rune, sha256: sha(rune), state: runeState,
      ids: (await tree()).nodes.filter(n => n.key?.startsWith("archived")).map(n => n.key) }, null, 1));
    log("receipt", { tag, pid: child.pid, receipt });
    if (env0.ARCHIVED_AX_WAIT) {
      await until("the AX collector's continue", () => existsSync(join(out, "continue")), 600000);
      rmSync(join(out, "continue"));
    }
  }
  const quit = async () => {
    await rpc("record.stop").catch(e => log("record-stop", { message: e.message }));
    const asked = rpc("quit", { confirm: true }).then(() => null, e => e.message);
    await until("Rune quitting", () => child.exitCode !== null || child.signalCode !== null, 15000);
    log("rune-quit", { tag, pid: child.pid, exit: child.exitCode, signal: child.signalCode, reply: await Promise.race([asked, delay(0).then(() => "none")]) });
    assert.ok(child.exitCode === 0 && child.signalCode === null, "Rune quit cleanly");
  };
  return {
    measure, quit,
    snap: async name => {
      const raw = join(stage, `snap-382-archived-${tag}-${name}.png`);
      await rpc("snap", { path: raw });
      execFileSync("sips", ["-s", "format", "png", "-Z", "1280", raw, "--out", join(out, `rune-${tag}-${name}.png`)], { stdio: "ignore" });
      rmSync(raw, { force: true });
    },
    // Open displays the recorded chat from its exact archive owner.
    open: async () => {
      const key = (await tree()).nodes.find(n => n.key?.startsWith("archived-open:") && n.key.endsWith(":block%3Aseed-helper"))?.key;
      assert.ok(key, "helper's Open");
      await click(key);
      const transcript = key.replace("archived-open:", "archived-transcript:");
      await until("the archived transcript", async () => (await tree()).nodes.some(n => n.key === transcript));
      log("rune-open", { key, transcript });
    },
  };
}

async function steps(client, open, phase) {
  const w = await open(phase);
  record(client, phase, await w.measure());
  await w.snap(phase);
  if (phase === "populated") {
    await w.open();
    record(client, "open", await w.measure());
    await w.snap("open");
  }
  await w.quit();
}

try {
  await steps("electron", openElectron, "empty");
  await steps("rune", tag => openRune(tag, results.electron.empty.window), "empty");
  seed();
  // Both clients read the owner's portfolio: wait until it lists the closed effort.
  await until("the closed effort in the portfolio", () => JSON.parse(execFileSync("rex-effort", ["portfolio", "--json"],
    { encoding: "utf8" })).some(e => e.name === closed && e.live === false), 60000);
  await steps("electron", openElectron, "populated");
  await steps("rune", tag => openRune(tag, results.electron.empty.window), "populated");
} finally {
  unseed();
  for (const child of opened) {
    if (child.exitCode === null && child.signalCode === null) { child.kill(); log("killed-after-error", { pid: child.pid }); }
  }
  const after = { front: front(), pasteboard: pasteboard() };
  if (after.front !== before.front && before.front) {
    execFileSync("osascript", ["-e", `tell application id "${before.front}" to activate`], { stdio: "ignore" });
    after.frontRestored = front();
  }
  log("after", { ...after, pasteboardUnchanged: after.pasteboard === before.pasteboard, evidence: readdirSync(out).length });
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
}
