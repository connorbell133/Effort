// Live Settings proof (EFT-364; the modal's focus trap and return route, EFT-381): Rune and the
// renderer Electron shows, phase by phase on the same private owners (stage.sh), recorded side by
// side. Rune runs in the background (--inspect-background) and takes input only through its
// inspector. The renderer is served by private gateways on leased ports and driven in headless
// Chromium. Neither takes focus, touches the clipboard or meets a system dialog, and nothing reads
// or writes ~/.rex-effort. Source the stage's env.sh first.
//
//   node live.mjs BUILT_ROOT
//
// BUILT_ROOT is a checkout whose engine, gateway and renderer are built (bin/rex-effort serve --http
// works there) and which has apps/desktop's playwright-core. SETTINGS_AX names the read-only macOS
// AX helper, run on this Rune's own PID at three phases; SETTINGS_AX_OUT is where its JSON goes;
// SETTINGS_AX_WAIT is how long (seconds) to hold the saved-value phase for an independent probe.
// SETTINGS_FROM=7 skips phases 2-6 (and the AX hold) on a fresh stage, seeding the value phase 6 leaves.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const env = process.env;
const { SETTINGS_STAGE: stage, SETTINGS_EFFORT: effort, SETTINGS_STUDIO_EFFORT: studioEffort } = env;
assert.match(stage ?? "", /^\/tmp\/eft364\.[^/]+$/);
assert.ok(env.REX_EFFORT_HOME?.startsWith(stage), "a private REX_EFFORT_HOME");
const [port, studioPort] = [Number(env.SETTINGS_PORT), Number(env.SETTINGS_STUDIO_PORT)];
for (const p of [port, studioPort]) assert.ok(p > 1024 && p !== 5199, "leased ports, never the dev gateway's");
const built = process.argv[2];
assert.ok(built && existsSync(join(built, "bin/rex-effort")), "pass BUILT_ROOT");
const out = join(stage, "evidence");
mkdirSync(out, { recursive: true });
const binary = env.SETTINGS_RUNE ?? fileURLToPath(new URL("../../target/debug/effort-rune", import.meta.url));
const tree_ = fileURLToPath(new URL("../..", import.meta.url));
const build = {
  rune: binary,
  sha256: createHash("sha256").update(readFileSync(binary)).digest("hex"),
  head: execFileSync("git", ["-C", tree_, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  dirty: execFileSync("git", ["-C", tree_, "status", "--short"], { encoding: "utf8" }).trim().split("\n").filter(Boolean),
  reference: execFileSync("git", ["-C", built, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
};
writeFileSync(join(out, "build.json"), JSON.stringify(build, null, 2));
const started = performance.now();
const results = [];
const log = (event, fields = {}) => {
  const line = { t: +((performance.now() - started) / 1000).toFixed(2), event, ...fields };
  results.push(line);
  console.log(JSON.stringify(line));
};
log("build", build);
const CAP = "Max parallel checkouts";
const effortFile = (dir, name) => join(stage, dir, "config/efforts", `${name}.json`);
const capIn = (dir, name) => JSON.parse(readFileSync(effortFile(dir, name), "utf8")).burst?.checkout_policy?.max_checkouts;
const savedCap = () => capIn("a", effort);
const studioCap = () => capIn("b", studioEffort);
const project = () => JSON.parse(execFileSync(join(built, "bin/rex-effort"), ["-e", effort, "project-config", "--json"], { encoding: "utf8", timeout: 20000 }));
const until = async (what, test, ms = 20000) => {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) { if (await test()) return; await delay(100); }
  throw Error(`never saw ${what}`);
};

// A locked console shows no window, background or not: stop before launching anything.
const consoleState = execFileSync("ioreg", ["-n", "Root", "-d1", "-a"], { encoding: "utf8" });
const locked = /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(consoleState);
log("console", { locked });
if (locked) throw Error("The console is locked: no native window is launched.");
// SETTINGS_FOREGROUND=1 runs the window in front (the approved replay); the app in front before it
// is brought back at the end. Input still goes only through Rune's inspector.
const foreground = env.SETTINGS_FOREGROUND === "1";
const frontApp = () => /(?:"CFBundleIdentifier"=|bundleID=)"([^"]+)"/.exec(
  execFileSync("lsappinfo", ["info", "-only", "bundleid", execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim()], { encoding: "utf8" }))?.[1];
const before = foreground ? frontApp() : undefined;
log("focus-before", { foreground, app: before ?? null });

// ---- Rune, through its inspector --------------------------------------------------------------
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
const node = async key => by(await tree(), key);
// Keys are `purpose:host:session`, each ID segment percent-encoded as `model.rs` `encode_key`
// does (`%`, `:`, `/`), since work IDs such as `block:…` carry separators. The session IDs come
// from the live tree (the staged sessions' rows), never from a guess.
const encode = id => id.replace(/%/g, "%25").replace(/:/g, "%3A").replace(/\//g, "%2F");
const ids = { local: `local:${encode(effort)}`, studio: `studio:${encode(studioEffort)}` };
const sessionRow = (state, host, name) => state.nodes.find(n => n.key?.startsWith(`session:${host}:`)
  && (n.name === name || n.key === `session:${host}:${encode(name)}`));
const k = purpose => `${purpose}:${ids.local}`;
const s = purpose => `${purpose}:${ids.studio}`;
const input = event => rpc("input", { event, awaitFrame: true });
const focus = id => rpc("input", { event: { focus_key: id }, awaitFrame: true });
const press = name => input({ type: "key", name });
const typeInto = async (field, text) => {
  await focus(field);
  const now = (await node(field))?.value ?? "";
  for (let i = 0; i < now.length + 2; i++) await press("Backspace");
  await input({ type: "type", text, every: 0.01 });
};
const act = async (id, action = "click") => {
  for (let attempt = 0; attempt < 6; attempt++) {
    const state = await tree();
    assert.ok(by(state, id)?.actions?.includes(action), `${id} ${action}`);
    try { return await rpc("action", { revision: state.revision, key: id, action, awaitFrame: true }); }
    catch (error) { if (!error.message.includes("stale tree revision")) throw error; await delay(50); }
  }
  throw Error(`${id} stayed stale`);
};
const runeSees = (what, test, ms) => until(`Rune ${what}`, async () => test(await tree()), ms);

// Every control in the live tree has its key, name and role, and no key is used twice.
const CONTROL = new Set(["button", "textbox", "text_input", "checkbox", "radio", "radio_button", "link", "menu_item", "tab", "switch", "slider"]);
const audits = [];
const audit = async phase => {
  const { nodes } = await tree();
  const controls = nodes.filter(n => n.actions?.length || CONTROL.has(String(n.role ?? "").toLowerCase()));
  const keys = nodes.map(n => n.key).filter(Boolean);
  const duplicates = [...new Set(keys.filter((x, i) => keys.indexOf(x) !== i))];
  const incomplete = controls.filter(n => !n.key || !n.name || !n.role).map(n => ({ key: n.key, role: n.role, name: n.name }));
  const rows = controls.map(n => ({ key: n.key, role: n.role, name: n.name, description: n.description,
    value: n.value, states: n.states, actions: n.actions }));
  const result = { phase, controls: rows.length, duplicates, incomplete, rows };
  writeFileSync(join(out, `rune-audit-${phase}.json`), JSON.stringify(result, null, 2));
  audits.push({ phase, controls: rows.length, duplicates, incomplete });
  return result;
};
const AX = env.SETTINGS_AX;
const FROM = Number(env.SETTINGS_FROM ?? 1);
const ax = (phase, ids) => {
  if (!AX) return log("ax-skipped", { phase });
  // The first AX read of a window can return only its frame, so one warm-up read goes first.
  const warm = spawnSync(AX, [String(app.pid), ...ids], { encoding: "utf8", timeout: 20000 });
  const run = spawnSync(AX, [String(app.pid), ...ids], { encoding: "utf8", timeout: 20000 });
  const file = join(env.SETTINGS_AX_OUT ?? out, `ax-${phase}.json`);
  writeFileSync(file, run.stdout || JSON.stringify({ exit: run.status, stderr: run.stderr }));
  log("ax", { phase, pid: app.pid, warmExit: warm.status, exit: run.status, stderr: run.stderr.trim() || undefined, file });
};

// ---- The renderer, in headless Chromium -------------------------------------------------------
const gateway = (dir, p) => spawn(join(built, "bin/rex-effort"), ["serve", "--http"], {
  env: { ...env, REX_EFFORT_HOME: join(stage, dir, "config"), REX_EFFORT_STATE: join(stage, dir, "state"),
    REX_EFFORT_ENGINE_EXECUTABLE: join(stage, dir, "engine"), REX_EFFORT_HTTP_PORT: String(p) },
  stdio: ["ignore", "ignore", "pipe"],
});
const gateways = [gateway("b", studioPort), gateway("a", port)];
gateways.forEach((g, i) => g.stderr.on("data", d => writeFileSync(join(out, `gateway-${"ba"[i]}.log`), d, { flag: "a" })));
const { chromium } = createRequire(join(built, "apps/desktop/package.json"))("playwright-core");
let browser, context, page;
const phases = [];
const phase = async (n, name, at = page) => {
  const id = `${String(n).padStart(2, "0")}-${name}`;
  await rpc("snap", { path: join(out, `rune-${id}.png`) });
  writeFileSync(join(out, `rune-${id}-tree.json`), JSON.stringify((await rpc("tree")).tree, null, 2));
  // The parity scope is checkout policy and project setup: on the agents page, show checkout policy.
  const policy = at.getByRole("heading", { name: "Checkout policy", exact: true });
  if (await policy.count()) await policy.first().evaluate(h => h.scrollIntoView({ block: "start" }));
  await at.screenshot({ path: join(out, `electron-${id}.png`) });
  writeFileSync(join(out, `electron-${id}-aria.yml`), await at.locator("body").ariaSnapshot());
  phases.push(id);
  log("phase", { id });
  return id;
};
try {
  for (const p of [studioPort, port]) for (let i = 0; ; i++) {
    try { await fetch(`http://127.0.0.1:${p}/`); break; }
    catch { if (i > 120) throw Error(`gateway on ${p} did not start`); await delay(150); }
  }
  await rpc("hello");
  // Stop before recording when the window does not show the staged session.
  await runeSees("the staged session in the sidebar", st => sessionRow(st, "local", effort), 30000)
    .catch(() => { throw Error("Rune's sidebar does not show the staged session: not recording."); });
  await runeSees("the studio session in the sidebar", st => sessionRow(st, "studio", studioEffort), 30000);
  const rows = await tree();
  ids.local = sessionRow(rows, "local", effort).key.slice("session:".length);
  ids.studio = sessionRow(rows, "studio", studioEffort).key.slice("session:".length);
  log("sidebar", { local: k("session"), studio: s("session") });

  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2,
    colorScheme: "dark", recordVideo: { dir: out, size: { width: 1280, height: 800 } } });
  page = await context.newPage();
  // The inspector records 300 s at most, so Rune is recorded in two parts, paused for the AX hold.
  await rpc("record.start", { path: join(out, "rune-1.mp4"), fps: 24, maxDuration: 300 });
  // The agents route names the effort only, so each effort is opened on its own owner's gateway.
  const settingsOf = (name, on = port) => page.goto(`http://127.0.0.1:${on}/settings/agents?effort=${encodeURIComponent(name)}`);
  await settingsOf(effort);
  const webCap = page.getByRole("textbox", { name: CAP, exact: true });
  await webCap.waitFor({ timeout: 30000 });

  // The return route: the session open before Settings is open again after it closes.
  await act(k("session"));
  await runeSees("the open session", st => by(st, "conversation") && by(st, k("session"))?.states?.includes("selected"));
  await act("settings");
  await runeSees("the Settings modal focused", st => by(st, "settings-page")?.states?.includes("focused"));
  await act(k("settings-effort"));
  await runeSees("the cap field", st => by(st, k("cap-input")) && by(st, k("project-name")), 30000);
  await phase(1, "open");
  await audit("01-open");

  // EFT-381: Tab stays inside the modal in both clients (AppRouteModal's focus trap).
  const runeTabs = [];
  await focus("settings-page");
  for (let i = 0; i < 12; i++) {
    await press("Tab");
    runeTabs.push((await tree()).nodes.find(n => n.states?.includes("focused"))?.key ?? null);
  }
  const inRune = new Set((await tree()).nodes.filter(n => n.key).map(n => n.key));
  assert.ok(runeTabs.every(key => key && inRune.has(key) && key !== "settings" && !key.startsWith("session:")),
    `Rune's Tab left the modal: ${runeTabs}`);
  const webTabs = [];
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    webTabs.push(await page.evaluate(() => {
      const el = document.activeElement;
      return { inside: !!el?.closest("[data-app-modal]"), name: el?.getAttribute("aria-label") ?? el?.textContent?.trim().slice(0, 40) ?? null };
    }));
  }
  assert.ok(webTabs.every(t => t.inside), "the renderer's Tab left the modal");
  log("focus-containment", { rune: runeTabs, electron: webTabs });
  await focus("settings-page");
  await page.locator("[data-app-modal]").focus();

  // SETTINGS_FROM=7 resumes on a fresh stage after a run whose phases 1-6 passed.
  if (FROM < 7) {
    // 2. EFT-331: Rune holds a draft while the renderer saves; leaving the field writes nothing.
    await typeInto(k("cap-input"), "5");
    await webCap.fill("3");
    await webCap.press("Enter");
    await until("the renderer's 3 saved", () => savedCap() === 3);
    await runeSees("the changed-elsewhere notice", st => by(st, k("cap-elsewhere")));
    const runeNotice = (await node(k("cap-elsewhere"))).name;
    await focus("settings-page");
    await delay(1500);
    const blurred = await tree();
    assert.equal(savedCap(), 3, "leaving the field wrote nothing");
    assert.equal(by(blurred, k("cap-input")).value, "5", "the draft stays");
    assert.ok(by(blurred, k("cap-elsewhere")), "the notice stays");
    await phase(2, "stale-draft");
    await audit("02-stale-draft");
    ax("02-stale-draft", ["settings-heading", k("cap-input"), k("cap-elsewhere"), k("cap-reset")]);
    log("blur-kept-newer", { saved: savedCap(), runeDraft: "5", runeNotice });

    // 3. Enter writes the draft over it.
    await focus(k("cap-input"));
    await press("Enter");
    await until("Rune's 5 saved by Enter", () => savedCap() === 5);
    await until("the renderer to show 5", async () => (await webCap.inputValue()) === "5");
    await phase(3, "saved");
    await audit("03-saved");
    const axIds = ["settings", "settings-page", "settings-nav", "settings-section-agents", "settings-heading", "settings-back", k("settings-effort"), s("settings-effort"),
      k("cap-input"), k("cap-reset"), k("project-name"), k("setup-save")];
    ax("03-saved", axIds);
    const receipt = join(out, "ax-ready.json");
    writeFileSync(receipt, JSON.stringify({ pid: app.pid, ids: axIds, at: new Date().toISOString(), done: join(out, "ax-done") }, null, 2));
    log("ax-ready", { receipt, pid: app.pid, ids: axIds, waitSeconds: Number(env.SETTINGS_AX_WAIT ?? 0) });
    await rpc("record.stop");
    const axDeadline = performance.now() + 1000 * Number(env.SETTINGS_AX_WAIT ?? 0);
    while (performance.now() < axDeadline && !existsSync(join(out, "ax-done"))) await delay(500);
    await rpc("record.start", { path: join(out, "rune-2.mp4"), fps: 24, maxDuration: 300 });

    // 4. The mirror: the renderer holds a draft while Rune saves.
    await webCap.click();
    await webCap.fill("7");
    await typeInto(k("cap-input"), "4");
    await press("Enter");
    await until("Rune's 4 saved", () => savedCap() === 4);
    const webNotice = page.getByRole("status").filter({ hasText: "Changed elsewhere to 4" });
    await webNotice.waitFor({ timeout: 20000 });
    const electronNotice = (await webNotice.innerText()).trim();
    await webCap.press("Tab");
    await delay(1500);
    assert.equal(savedCap(), 4, "the renderer's Tab wrote nothing either");
    await phase(4, "mirror");
    await webCap.click();
    await webCap.press("Escape");
    assert.equal(await webCap.inputValue(), "4");
    log("mirror", { saved: savedCap(), electronNotice, runeNotice,
      sameWords: electronNotice.replace(/\d+/g, "N") === runeNotice.replace(/\d+/g, "N") });

    // 5. Invalid input: refused by each client with the same words, never sent.
    await typeInto(k("cap-input"), "-1");
    await press("Enter");
    await runeSees("the invalid-input problem", st => by(st, k("cap-problem")));
    const runeInvalid = (await node(k("cap-problem"))).name;
    await webCap.fill("-1");
    await webCap.press("Enter");
    const webInvalid = page.getByText("-1 is below 0").first();
    await webInvalid.waitFor();
    const electronInvalid = (await webInvalid.innerText()).trim();
    assert.equal(savedCap(), 4);
    await phase(5, "invalid");
    await audit("05-invalid");
    log("invalid", { runeInvalid, electronInvalid, same: runeInvalid === electronInvalid, saved: savedCap() });

    // 6. A save the engine refuses: the effort's config cannot be written.
    const dir = join(stage, "a/config/efforts");
    chmodSync(effortFile("a", effort), 0o400);
    chmodSync(dir, 0o500);
    let runeRefused, electronRefused;
    try {
      await typeInto(k("cap-input"), "6");
      await press("Enter");
      await runeSees("the engine's refusal", st => by(st, k("cap-problem"))?.name?.startsWith(`Could not change ${CAP}:`));
      runeRefused = (await node(k("cap-problem"))).name;
      await webCap.fill("6");
      await webCap.press("Enter");
      const toast = page.getByText(`Could not change ${CAP}`).first();
      await toast.waitFor({ timeout: 20000 });
      electronRefused = (await toast.locator("xpath=..").innerText()).trim();
      await phase(6, "refused");
    } finally {
      chmodSync(dir, 0o700);
      chmodSync(effortFile("a", effort), 0o600);
    }
    assert.equal(savedCap(), 4, "the refused save left the value");
    log("refused", { runeRefused, electronRefused, saved: savedCap() });
  } else {
    // Where phase 6 leaves it: the effort holds its own 4.
    await webCap.fill("4");
    await webCap.press("Enter");
    await until("the seeded 4", () => savedCap() === 4);
    await runeSees("the seeded 4 in Rune", st => by(st, k("cap-input"))?.value === "4" && by(st, k("cap-reset")));
    log("resumed", { from: FROM, saved: savedCap() });
  }

  // 7. Reset, from each client in turn. Escape only drops an edit Rune still holds: with none it closes Settings.
  if ((await node(k("cap-input")))?.value !== String(savedCap() ?? "")) await press("Escape");
  await act(k("cap-reset"));
  await until("Rune's reset", () => savedCap() === undefined);
  // With the override gone both clients show the inherited built-in 0 (measured live), and no Reset.
  const inherited = "0";
  const webReset = page.getByRole("button", { name: `Reset ${CAP}` });
  await runeSees("the reset in Rune", st => !by(st, k("cap-reset")) && by(st, k("cap-input"))?.value === inherited);
  await until("the renderer to show the reset", async () => (await webCap.inputValue()) === inherited && (await webReset.count()) === 0);
  await webCap.fill("2");
  await webCap.press("Enter");
  await until("the renderer's 2", () => savedCap() === 2);
  await runeSees("the renderer's 2 in Rune", st => by(st, k("cap-input"))?.value === "2");
  await page.getByRole("button", { name: `Reset ${CAP}` }).click();
  await until("the renderer's reset", () => savedCap() === undefined);
  await runeSees("the renderer's reset in Rune", st => by(st, k("cap-input"))?.value === inherited && !by(st, k("cap-reset")));
  await until("the renderer's own Reset gone", async () => (await webCap.inputValue()) === inherited && (await webReset.count()) === 0);
  await phase(7, "reset");
  log("reset", { saved: savedCap() ?? null, rune: (await node(k("cap-input"))).value, runeReset: !!(await node(k("cap-reset"))),
    electron: await webCap.inputValue(), electronReset: await webReset.count() });

  // 8. EFT-290: the renderer saves the project setup while Rune holds an edit; Rune asks first.
  const before = project();
  await page.goto(`http://127.0.0.1:${port}/projects/${encodeURIComponent(before.key)}`);
  const webName = page.getByRole("textbox", { name: "Project name", exact: true });
  await webName.waitFor({ timeout: 30000 });
  await typeInto(k("project-name"), "Rune name");
  await webName.fill("Electron name");
  await page.getByRole("button", { name: "Save project setup" }).click();
  await until("the renderer's name saved", () => project().name === "Electron name");
  await runeSees("the setup notice", st => by(st, k("setup-elsewhere")));
  const held = await tree();
  assert.ok(by(held, k("setup-save")).states?.includes("disabled"), "Save waits for a choice");
  assert.equal(by(held, k("project-name")).value, "Rune name");
  const runeSetupNotice = by(held, k("setup-elsewhere")).name ?? "";
  await act(k("setup-keep-edits"));
  await act(k("setup-save"));
  await until("Rune's name saved over it", () => project().name === "Rune name");
  const after = project();
  await webName.fill("Electron draft");
  await typeInto(k("project-name"), "Rune again");
  await act(k("setup-save"));
  await until("Rune's second name", () => project().name === "Rune again");
  const webSetup = page.getByRole("alert").filter({ hasText: "was saved somewhere else" });
  await webSetup.waitFor({ timeout: 20000 });
  await phase(8, "setup-conflict");
  await audit("08-setup-conflict");
  log("setup", { revisions: [before.setup_revision, after.setup_revision, project().setup_revision],
    runeSetupNotice, electronSetupNotice: (await webSetup.innerText()).trim(), saved: project().name });

  // 9. Leaving with an unsaved name asks first in both (ProjectSetup's useBlocker).
  await typeInto(k("project-name"), "Leaving");
  await press("Escape");
  await runeSees("Rune's discard dialog", st => by(st, "settings-discard-dialog")
    && by(st, "settings-keep-editing")?.states?.includes("focused"));
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  const webLeave = page.getByRole("alertdialog", { name: "Discard project setup edits?" });
  await webLeave.waitFor({ timeout: 10000 });
  await delay(400); // both dialogs fade in: the still shows them settled
  await phase(9, "leave-prompt");
  await audit("09-leave-prompt");
  const runeLeave = by(await tree(), "settings-discard-dialog");
  await press("Escape");
  await runeSees("the kept edit", st => !by(st, "settings-discard-dialog") && by(st, k("project-name"))?.value === "Leaving");
  await webLeave.getByRole("button", { name: "Keep editing" }).click();
  assert.equal(await webName.inputValue(), "Electron draft", "the renderer kept its edit too");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.ok(project().name === "Rune again", "leaving sent nothing");
  log("leave", { rune: { role: runeLeave.role, name: runeLeave.name, description: runeLeave.description },
    electron: (await webLeave.count()) === 0 ? "closed after Keep editing" : "still open" });

  // 10. The connection: each client's controls and writes go to studio's own owner. Rune still
  // holds "Leaving", so picking studio asks, and Discard edits goes on.
  await focus("settings-page");
  await act(s("settings-effort"));
  await runeSees("the discard dialog for the picker", st => by(st, "settings-discard-dialog"));
  await act("settings-discard-edits");
  await runeSees("studio's settings", st => by(st, s("cap-input")) && by(st, s("setup-on-host")), 30000);
  await typeInto(s("cap-input"), "8");
  await press("Enter");
  await until("Rune's 8 on studio", () => studioCap() === 8);
  assert.equal(savedCap(), undefined, "nothing was written on this Mac's effort");
  const runeOnHost = (await node(s("setup-on-host"))).name;
  await settingsOf(studioEffort, studioPort);
  // The renderer on the studio owner's own gateway: it reads Rune's 8 and its 9 writes there only.
  const localGlobal = () => JSON.parse(readFileSync(join(stage, "a/config/burst.json"), "utf8")).checkout_policy?.max_checkouts;
  const webStudio = page.getByRole("textbox", { name: CAP, exact: true });
  await webStudio.waitFor({ timeout: 30000 });
  await until("the renderer reading studio's 8", async () => (await webStudio.inputValue()) === "8");
  const electronStudio = { gateway: studioPort, scope: await page.getByRole("combobox", { name: "Edit scope" }).inputValue().catch(() => null),
    read: await webStudio.inputValue() };
  await webStudio.fill("9");
  await webStudio.press("Enter");
  await until("the renderer's 9 on studio", () => studioCap() === 9);
  assert.equal(savedCap(), undefined, "the renderer wrote nothing on this Mac's effort");
  assert.equal(localGlobal(), undefined, "nor this Mac's global defaults");
  electronStudio.saved = studioCap();
  electronStudio.runeSaw9 = await runeSees("the renderer's 9 in Rune", st => by(st, s("cap-input"))?.value === "9", 15000).then(() => true, () => false);
  await phase(10, "studio");
  await audit("10-studio");
  ax("10-studio", [s("settings-effort"), s("cap-input"), s("setup-on-host"), k("settings-effort")]);
  log("studio", { runeSaved: 8, runeOnHost, electronStudio, local: savedCap() ?? null, studio: studioCap() });

  // 11. Escape leaves Settings; focus returns to the Settings button, and the session open
  // before it is open again (the renderer goes back in its history, here to its index).
  await focus("settings-page");
  await press("Escape");
  await runeSees("Settings closed", st => !by(st, "settings-page") && by(st, "settings")?.states?.includes("focused"));
  await runeSees("the session open again", st => by(st, "conversation") && by(st, k("session"))?.states?.includes("selected"));
  await page.keyboard.press("Escape");
  await page.locator("[data-app-modal]").waitFor({ state: "detached", timeout: 10000 });
  log("return-route", { rune: k("session"), electron: new URL(page.url()).pathname });
  await phase(11, "closed");
  await audit("11-closed");
  log("closed");
} finally {
  await rpc("record.stop").catch(e => log("record-stop-error", { message: e.message }));
  const video = page?.video();
  await context?.close().catch(() => {});
  if (video) log("electron-video", { path: await video.path().catch(() => null) });
  await browser?.close().catch(() => {});
  gateways.forEach(g => g.kill());
  await rpc("quit").catch(() => app.kill());
  await delay(800);
  if (app.exitCode === null) app.kill();
  lines.close();
  if (before && before !== "com.apple.loginwindow") {
    spawnSync("open", ["-b", before]);
    log("focus-restored", { app: before, now: frontApp() ?? null });
  }
  // Nothing from this Mac's account may leave in a still or tree: no home path, no login name.
  const private_ = [homedir(), userInfo().username].filter(x => x && x.length > 2);
  const leaks = readdirSync(out).filter(f => /\.(json|yml)$/.test(f) && f !== "build.json" && f !== "results.json")
    .filter(f => private_.some(x => readFileSync(join(out, f), "utf8").includes(x)));
  log("sanitized", { clean: leaks.length === 0, leaks });
  writeFileSync(join(out, "audits.json"), JSON.stringify(audits, null, 2));
  writeFileSync(join(out, "results.json"), JSON.stringify({ build, phases, results }, null, 2));
}
