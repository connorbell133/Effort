// EFT-382 paired Settings → Effort proof on a same-name settings stage (`stage.sh ENGINE A B same`):
// local and studio each run an effort with the same name and their own values. Rune (bare binary,
// its inspector, background unless EFFORT_FOREGROUND=1) and the renderer (served by each owner's
// private gateway, headless Chromium) go through the same steps at 1280 × 800, dark: the page on
// local's effort, its source popover open and closed with Escape, the effort picker open, then
// studio's namesake with its own popover; then Notifications and Appearance, whose groups and switches
// this page shares. Each step leaves both screenshots, Rune's tree and
// control audit, and the measured rects and texts side by side. Nothing writes a setting: the
// effort files are checked unchanged at the end. Hold mac-live-slot; source the stage's env.sh.
//
//   node effort.mjs BUILT_ROOT
//
// BUILT_ROOT is a checkout with a built engine, gateway and renderer and apps/desktop's
// playwright-core. EFFORT_RUNE is the bare binary (default: this tree's target/debug). SETTINGS_AX
// names a read-only macOS AX helper run on Rune's PID at the popover and picker steps;
// EFFORT_AX_WAIT holds each of those steps that many seconds (or until <out>/ax-done-STEP) for an
// independent collector, with a receipt (PID, binary, SHA-256, IDs) in <out>/ax-ready-STEP.json.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const env = process.env;
const { SETTINGS_STAGE: stage, SETTINGS_EFFORT: effort, SETTINGS_STUDIO_EFFORT: studioEffort } = env;
assert.match(stage ?? "", /^\/tmp\/eft364\.[^/]+$/);
assert.equal(studioEffort, effort, "a same-name stage: stage.sh ENGINE A B same");
const [port, studioPort] = [Number(env.SETTINGS_PORT), Number(env.SETTINGS_STUDIO_PORT)];
for (const p of [port, studioPort]) assert.ok(p > 1024 && p !== 5199, "leased ports, never the dev gateway's");
const built = process.argv[2];
assert.ok(built && existsSync(join(built, "bin/rex-effort")), "pass BUILT_ROOT");
const out = join(stage, "evidence-effort");
mkdirSync(out, { recursive: true });
const binary = env.EFFORT_RUNE ?? fileURLToPath(new URL("../../target/debug/effort-rune", import.meta.url));
const tree_ = fileURLToPath(new URL("../..", import.meta.url));
const sha = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const build = {
  rune: binary, sha256: sha(binary),
  head: execFileSync("git", ["-C", tree_, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  dirty: execFileSync("git", ["-C", tree_, "status", "--short"], { encoding: "utf8" }).trim().split("\n").filter(Boolean),
  reference: execFileSync("git", ["-C", built, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
};
const started = performance.now();
const results = [];
const log = (event, fields = {}) => {
  const line = { t: +((performance.now() - started) / 1000).toFixed(2), event, ...fields };
  results.push(line);
  console.log(JSON.stringify(line));
};
log("build", build);
const until = async (what, test, ms = 30000) => {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) { if (await test()) return; await delay(100); }
  throw Error(`never saw ${what}`);
};

// Seed each owner's effort with its own values: a disposable stage's files, before either client starts.
const effortFile = dir => join(stage, dir, "config/efforts", `${effort}.json`);
const seed = (dir, values) => writeFileSync(effortFile(dir), JSON.stringify({ ...JSON.parse(readFileSync(effortFile(dir), "utf8")), ...values }, null, 2));
seed("a", { interval: 5, notify_orchestrator: false });
seed("b", { interval: 9, merge_ready: ["ready", "lint"] });
const seeded = { a: sha(effortFile("a")), b: sha(effortFile("b")) };

const consoleState = execFileSync("ioreg", ["-n", "Root", "-d1", "-a"], { encoding: "utf8" });
if (/<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(consoleState)) throw Error("The console is locked: no native window is launched.");
const foreground = env.EFFORT_FOREGROUND === "1";
const frontApp = () => /(?:"CFBundleIdentifier"=|bundleID=)"([^"]+)"/.exec(
  execFileSync("lsappinfo", ["info", "-only", "bundleid", execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim()], { encoding: "utf8" }))?.[1];
const pasteboard = () => createHash("sha256").update(execFileSync("pbpaste", { encoding: "buffer" })).digest("hex");
const before = { front: frontApp() ?? null, pasteboard: pasteboard() };
log("before", { foreground, ...before });

// ---- Rune ---------------------------------------------------------------------------------------
const app = spawn(binary, ["--inspect-socket", "stdin", ...(foreground ? [] : ["--inspect-background"]), "--size", "1280x800", "--theme", "dark"], {
  env: { ...env, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: join(stage, "rune-state") },
  stdio: ["pipe", "pipe", "inherit"],
});
log("rune-started", { pid: app.pid });
const lines = createInterface({ input: app.stdout });
const pending = new Map();
let next = 0;
lines.on("line", line => { try { const r = JSON.parse(line); pending.get(r.id)?.(r); } catch { /* diagnostics */ } });
const rpc = (method, params = {}) => new Promise((done, fail) => {
  const id = ++next;
  const stop = setTimeout(() => { pending.delete(id); fail(Error(`${method} timed out`)); }, 8000);
  pending.set(id, r => { pending.delete(id); clearTimeout(stop); r.error ? fail(Error(`${method}: ${r.error.message}`)) : done(r.result); });
  app.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
});
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
const tree = async () => { const s = await rpc("tree"); return { ...s, nodes: flatten(s.tree.accessibility) }; };
const by = (state, key) => state.nodes.find(n => n.key === key);
const rectOf = (state, key) => state.tree.elements.find(e => e.key === key)?.rect?.map(v => +v.toFixed(2)) ?? null;
// `model.rs` `encode_key`: `purpose:host:session`, each ID percent-encoded (`%`, `:`, `/`).
const encode = id => id.replace(/%/g, "%25").replace(/:/g, "%3A").replace(/\//g, "%2F");
const k = (purpose, host = "local") => `${purpose}:${host}:${encode(effort)}`;
const press = name => rpc("input", { event: { type: "key", name }, awaitFrame: true });
const act = async (id, action = "click") => {
  for (let attempt = 0; attempt < 8; attempt++) {
    const state = await tree();
    assert.ok(by(state, id)?.actions?.includes(action), `${id} ${action}`);
    try { await rpc("action", { revision: state.revision, key: id, action, awaitFrame: true }); await delay(250); return; }
    catch (error) { if (!error.message.includes("stale tree revision")) throw error; await delay(60); }
  }
  throw Error(`${id} stayed stale`);
};
const runeSees = (what, test, ms) => until(`Rune ${what}`, async () => test(await tree()), ms);
const audits = [];
const audit = async step => {
  const { nodes } = await tree();
  // A control takes a press or focus; text and rows offer only scroll-into-view.
  const controls = nodes.filter(n => n.actions?.some(a => a === "click" || a === "focus"));
  const keys = nodes.map(n => n.key).filter(Boolean);
  const duplicates = [...new Set(keys.filter((x, i) => keys.indexOf(x) !== i))];
  const incomplete = controls.filter(n => !n.key || !n.name || !n.role).map(n => n.key ?? n.name);
  writeFileSync(join(out, `rune-audit-${step}.json`), JSON.stringify(controls.map(n => ({ key: n.key, role: n.role, name: n.name,
    description: n.description, states: n.states, actions: n.actions })), null, 1));
  audits.push({ step, controls: controls.length, duplicates, incomplete });
  assert.deepEqual([duplicates, incomplete], [[], []], `step ${step}: duplicate or incomplete controls`);
};
// The step stays on screen while a trusted collector reads this PID's IDs, then the run goes on.
const hold = async (step, ids) => {
  const receipt = join(out, `ax-ready-${step}.json`), done = join(out, `ax-done-${step}`);
  writeFileSync(receipt, JSON.stringify({ step, pid: app.pid, binary, sha256: build.sha256, head: build.head, ids, done,
    at: new Date().toISOString() }, null, 1));
  log("ax-ready", { step, receipt, pid: app.pid, waitSeconds: Number(env.EFFORT_AX_WAIT ?? 0) });
  const deadline = performance.now() + 1000 * Number(env.EFFORT_AX_WAIT ?? 0);
  while (performance.now() < deadline && !existsSync(done)) await delay(500);
  log("ax-released", { step, collected: existsSync(done) });
};
const ax = (step, ids) => {
  if (!env.SETTINGS_AX) return log("ax-skipped", { step });
  const warm = spawnSync(env.SETTINGS_AX, [String(app.pid), ...ids], { encoding: "utf8", timeout: 20000 });
  const run = spawnSync(env.SETTINGS_AX, [String(app.pid), ...ids], { encoding: "utf8", timeout: 20000 });
  writeFileSync(join(out, `ax-${step}.json`), run.stdout || JSON.stringify({ exit: run.status, stderr: run.stderr }));
  log("ax", { step, pid: app.pid, warmExit: warm.status, exit: run.status });
};

// ---- The renderer -------------------------------------------------------------------------------
const gateway = (dir, p) => spawn(join(built, "bin/rex-effort"), ["serve", "--http"], {
  env: { ...env, REX_EFFORT_HOME: join(stage, dir, "config"), REX_EFFORT_STATE: join(stage, dir, "state"),
    REX_EFFORT_ENGINE_EXECUTABLE: join(stage, dir, "engine"), REX_EFFORT_HTTP_PORT: String(p) },
  stdio: ["ignore", "ignore", "pipe"],
});
const gateways = [gateway("b", studioPort), gateway("a", port)];
gateways.forEach((g, i) => g.stderr.on("data", d => writeFileSync(join(out, `gateway-${"ba"[i]}.log`), d, { flag: "a" })));
const { chromium } = createRequire(join(built, "apps/desktop/package.json"))("playwright-core");
let browser, context, page;

// The same parts in both, as rects (x, y, w, h) and texts.
const SUMMARY = { effort: "Overridden for this effort", global: "Inherited from the global burst.json", "built-in": "Built-in default" };
const runeMeasure = async (host, open) => {
  const t = await tree();
  const layers = ["project", "effort", "global", "built-in"].map(id => by(t, k(`source-layer-${open}-${id}`, host)));
  return {
    header: rectOf(t, k("effort-settings", host)), picker: rectOf(t, "settings-effort-picker"),
    pickerText: by(t, "settings-effort-picker")?.description?.match(/settings of (.+?) on host/)?.[1] ?? null,
    group: rectOf(t, `${k("area-Effort", host)}-group`), row: rectOf(t, k("setting-interval", host)),
    value: by(t, k("value-interval", host))?.description ?? null, marker: rectOf(t, k("source-interval", host)),
    markerName: by(t, k("source-interval", host))?.name ?? null,
    switch: rectOf(t, k("value-notify_orchestrator", host)), problem: by(t, k("problem-merge_ready", host))?.name ?? null,
    popover: open ? rectOf(t, k(`sources-${open}`, host)) : null,
    layers: open ? layers.map(l => l?.name ?? null) : null,
    layerRows: open ? ["project", "effort", "global", "built-in"].map(id => rectOf(t, k(`source-layer-${open}-${id}`, host))) : null,
    options: by(t, "settings-effort-picker-options") ? t.nodes.filter(n => n.role === "list-box-option" || n.key?.startsWith("settings-effort-option:")).map(n => n.name) : null,
  };
};
const WEB_PICKER = '[data-slot=select-trigger][aria-label="Effort"]';
const webMeasure = open => page.evaluate(([open, PICKER]) => {
  const r = el => { const b = el?.getBoundingClientRect(); return b && b.width > 0 ? [b.x, b.y, b.width, b.height].map(v => +v.toFixed(2)) : null; };
  const q = s => document.querySelector(s);
  const row = q("#setting-interval");
  const pop = q("[data-slot=popover-popup]");
  return {
    header: r(q("section#effort")), picker: r(q(PICKER)), pickerText: q(PICKER)?.textContent?.trim() ?? null,
    group: r(q("section#area-Effort [data-slot=settings-group]")), row: r(row),
    value: row?.querySelector("span.font-mono.bg-muted, .bg-muted")?.textContent ?? null,
    marker: r(row?.querySelector("button[aria-label$='Show where this value comes from']")),
    markerName: row?.querySelector("button[aria-label$='Show where this value comes from']")?.getAttribute("aria-label") ?? null,
    switch: r(q("#setting-notify_orchestrator [role=switch]")),
    problem: q("#setting-merge_ready .text-destructive-foreground")?.textContent?.trim() ?? null,
    popover: open ? r(pop) : null,
    // The name and value are separate flex items: innerText keeps them apart.
    layers: open ? [...(pop?.querySelectorAll("li") ?? [])].map(li => li.innerText.trim().split(/\s*\n\s*/).join(" · ")) : null,
    layerRows: open ? [...(pop?.querySelectorAll("li") ?? [])].map(r) : null,
    options: [...document.querySelectorAll("[role=option]")].map(o => o.textContent.trim()),
  };
}, [open, WEB_PICKER]);
const steps = [];
const shared = [];
const step = async (n, name, host, open = null) => {
  const id = `${String(n).padStart(2, "0")}-${name}`;
  await delay(400); // popovers and selects fade in: the stills show them settled
  await rpc("snap", { path: join(out, `rune-${id}.png`) });
  writeFileSync(join(out, `rune-${id}-tree.json`), JSON.stringify((await rpc("tree")).tree, null, 1));
  await page.screenshot({ path: join(out, `electron-${id}.png`) });
  writeFileSync(join(out, `electron-${id}-aria.yml`), await page.locator("body").ariaSnapshot());
  const m = { rune: await runeMeasure(host, open), electron: await webMeasure(open) };
  steps.push({ id, ...m });
  log("step", { id, ...m });
  await audit(id);
  return m;
};

try {
  for (const p of [studioPort, port]) for (let i = 0; ; i++) {
    try { await fetch(`http://127.0.0.1:${p}/`); break; }
    catch { if (i > 120) throw Error(`gateway on ${p} did not start`); await delay(150); }
  }
  await rpc("hello");
  await runeSees("both namesakes in the sidebar", st => by(st, k("session")) && by(st, k("session", "studio")), 40000)
    .catch(() => { throw Error("Rune's sidebar does not show both staged efforts: not recording."); });
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2,
    colorScheme: "dark", recordVideo: { dir: out, size: { width: 1280, height: 800 } } });
  page = await context.newPage();
  await rpc("record.start", { path: join(out, "rune.mp4"), fps: 24, maxDuration: 300 });
  // The renderer's route names the effort only; each namesake is opened on its own owner's gateway.
  const effortPage = on => page.goto(`http://127.0.0.1:${on}/settings/effort?effort=${encodeURIComponent(effort)}`);
  await effortPage(port);
  await page.locator("#setting-interval").waitFor({ timeout: 30000 });

  // 1. The page on local's effort.
  await act("settings");
  await act("settings-section-effort");
  await act("settings-effort-picker");
  await act(k("settings-effort-option"));
  await runeSees("local's rows", st => by(st, k("value-interval")), 30000);
  await step(1, "local", "local");

  // 2. Local's source popover: every layer, This effort in effect with 5.
  await act(k("source-interval"));
  await runeSees("the popover", st => by(st, k("sources-interval")));
  await page.locator("#setting-interval button[aria-label$='Show where this value comes from']").click();
  await page.locator("[data-slot=popover-popup]").waitFor();
  const popover = await step(2, "popover-local", "local", "interval");
  const popoverIds = [k("sources-interval"), ...["project", "effort", "global", "built-in"].map(id => k(`source-layer-interval-${id}`))];
  ax("02-popover", popoverIds);
  await hold("02-popover", popoverIds);

  // 3. Escape closes it in both; focus goes back to the button.
  await press("Escape");
  await page.keyboard.press("Escape");
  await runeSees("the button focused again", st => !by(st, k("sources-interval")) && by(st, k("source-interval"))?.states?.includes("focused"));
  const webFocus = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  log("escape", { rune: k("source-interval"), electron: webFocus });
  await step(3, "escaped", "local");
  // The page's own IDs: the section, the picker, a source button, the read-only switch and value.
  const pageIds = ["settings-section-effort", "settings-effort-picker", k("source-interval"), k("source-tickets"),
    k("value-notify_orchestrator"), k("value-interval")];
  ax("03-page", pageIds);
  await hold("03-page", pageIds);

  // 4. The picker open: Rune lists both namesakes by host; the renderer's options by name.
  await act("settings-effort-picker");
  await page.locator(WEB_PICKER).click();
  await page.getByRole("listbox").waitFor();
  await step(4, "picker", "local");
  const pickerIds = [k("settings-effort-option"), k("settings-effort-option", "studio")];
  ax("04-picker", pickerIds);
  await hold("04-picker", pickerIds);
  await page.keyboard.press("Escape");

  // 5. Studio's namesake, read from studio: its own values, problem and popover.
  await act(k("settings-effort-option", "studio"));
  await runeSees("studio's rows", st => by(st, k("value-interval", "studio")), 30000);
  await effortPage(studioPort);
  await page.locator("#setting-interval").waitFor({ timeout: 30000 });
  await step(5, "studio", "studio");
  await act(k("source-interval", "studio"));
  await page.locator("#setting-interval button[aria-label$='Show where this value comes from']").click();
  await page.locator("[data-slot=popover-popup]").waitFor();
  await step(6, "popover-studio", "studio", "interval");
  await press("Escape");
  await page.keyboard.press("Escape");
  log("popover", { local: popover });

  // 7–8. Notifications and Appearance, which share `group` and `switch` with this page: every
  // group and switch, in page order, beside the renderer's. Viewing them changes nothing.
  for (const [n, id] of [[7, "notifications"], [8, "appearance"]]) {
    await act(`settings-section-${id}`);
    await runeSees(`the ${id} page`, st => by(st, `settings-section-${id}`)?.states?.includes("selected") || st.nodes.some(x => x.key?.startsWith(`${id}-`)));
    await page.goto(`http://127.0.0.1:${port}/settings/${id}`);
    await page.locator("[data-slot=settings-group]").first().waitFor({ timeout: 30000 });
    await delay(400);
    const sid = `${n}-${id}`;
    await rpc("snap", { path: join(out, `rune-0${sid}.png`) });
    writeFileSync(join(out, `rune-0${sid}-tree.json`), JSON.stringify((await rpc("tree")).tree, null, 1));
    await page.screenshot({ path: join(out, `electron-0${sid}.png`) });
    writeFileSync(join(out, `electron-0${sid}-aria.yml`), await page.locator("body").ariaSnapshot());
    const t = await tree();
    const rune = {
      groups: t.tree.elements.filter(e => e.key?.endsWith("-group")).map(e => e.rect.map(v => +v.toFixed(2))),
      switches: t.nodes.filter(x => x.role === "switch").map(x => ({ key: x.key, name: x.name, rect: rectOf(t, x.key), states: x.states })),
    };
    const electron = await page.evaluate(() => {
      const r = el => { const b = el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(v => +v.toFixed(2)); };
      return {
        groups: [...document.querySelectorAll("[data-slot=settings-group]")].map(r),
        switches: [...document.querySelectorAll("[role=switch]")].map(x => ({ name: x.getAttribute("aria-label") ?? x.closest("[id]")?.id ?? null,
          rect: r(x), checked: x.getAttribute("aria-checked"), disabled: x.hasAttribute("disabled") || x.getAttribute("aria-disabled") === "true" })),
      };
    });
    shared.push({ id: `0${sid}`, rune, electron });
    log("shared", { id: `0${sid}`, rune, electron });
    await audit(`0${sid}`);
  }
} finally {
  await rpc("record.stop").catch(e => log("record-stop-error", { message: e.message }));
  const video = page?.video();
  await context?.close().catch(() => {});
  if (video) log("electron-video", { path: await video.path().catch(() => null) });
  await browser?.close().catch(() => {});
  gateways.forEach(g => g.kill());
  const quit = await rpc("quit", { confirm: true }).then(() => "confirmed", e => e.message);
  await until("Rune quitting", () => app.exitCode !== null || app.signalCode !== null, 15000).catch(() => app.kill());
  log("rune-quit", { pid: app.pid, quit, exit: app.exitCode, signal: app.signalCode });
  lines.close();
  if (foreground && before.front && before.front !== "com.apple.loginwindow" && frontApp() !== before.front) spawnSync("open", ["-b", before.front]);
  const after = { front: frontApp() ?? null, pasteboardUnchanged: pasteboard() === before.pasteboard,
    effortFilesUnchanged: sha(effortFile("a")) === seeded.a && sha(effortFile("b")) === seeded.b };
  log("after", after);
  const private_ = [homedir(), userInfo().username].filter(x => x && x.length > 2);
  const leaks = readdirSync(out).filter(f => /\.(json|yml)$/.test(f) && f !== "results.json")
    .filter(f => private_.some(x => readFileSync(join(out, f), "utf8").includes(x)));
  log("sanitized", { clean: leaks.length === 0, leaks });
  // Sizes side by side, per step: Rune's laid-out points beside the renderer's CSS pixels.
  const size = r => r && r.slice(2).join("x");
  const parity = steps.map(({ id, rune, electron }) => ({ id,
    ...Object.fromEntries(["picker", "group", "row", "marker", "switch", "popover"].map(f => [f, [size(electron[f]), size(rune[f])]])),
    layers: [electron.layers, rune.layers], markerName: [electron.markerName, rune.markerName], problem: [electron.problem, rune.problem] }));
  const sharedParity = shared.map(({ id, rune, electron }) => ({ id,
    groups: [electron.groups.map(size), rune.groups.map(size)], switches: [electron.switches.map(x => size(x.rect)), rune.switches.map(x => size(x.rect))] }));
  log("parity", { steps: parity, shared: sharedParity, audits });
  writeFileSync(join(out, "results.json"), JSON.stringify({ build, steps, parity, shared, sharedParity, audits, results }, null, 1));
}
