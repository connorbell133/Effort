// The EFT-362 pair: the Electron renderer (headless Chromium on a private gateway, spare port) and
// native Rune (background window, inspector input only) open the same staged Atlas dashboard at
// once, so both show the same Boards, the same preview and the same Board change. Source the
// stage's env.sh and pass the port. A changed preview is refused before anything is sent; then
// PROOF_CONFIRM (rune, electron or none; rune by default) confirms the fresh preview, once, on
// this disposable stage, and verify.sh shows Beacon's worktrees and blocks untouched. A stage is
// archived once: run each confirmer on a fresh stage.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const { PROOF_STAGE: stage, PROOF_ATLAS: atlas, PROOF_BEACON: beacon } = process.env;
assert.match(stage ?? "", /^\/private\/tmp\/eft362\.[^/]+$/);
const port = Number(process.argv[2]);
assert.ok(port > 1024 && port !== 5199, "a spare port, never the dev gateway's");
const ax = process.env.PROOF_AX; // the lead's read-only AX helper, optional
const confirmer = process.env.PROOF_CONFIRM ?? "rune";
assert.ok(["rune", "electron", "none"].includes(confirmer), "PROOF_CONFIRM is rune, electron or none");
// The stage's folders, worktrees and both sessions' blocks, read only.
const verify = () => JSON.parse(execFileSync(join(stage, "verify.sh"), { encoding: "utf8", timeout: 15000 }));
// Writes Rune's journal holds (settled ones are dismissed from it).
const journaled = () => {
  try { return (readFileSync(join(stage, "rune-state", "requests.json"), "utf8").match(/"upkeep\.apply"/g) ?? []).length; }
  catch { return 0; }
};
const root = fileURLToPath(new URL("../../../", import.meta.url));
const out = join(stage, "evidence");
mkdirSync(out, { recursive: true });
const started = performance.now();
const log = (event, fields = {}) =>
  console.log(JSON.stringify({ t: +((performance.now() - started) / 1000).toFixed(2), event, ...fields }));
const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];

// Rune, from this tree's debug build, against the stage's owner.
const binary = process.env.PROOF_RUNE ?? join(root, "rune/target/debug/effort-rune");
const app = spawn(binary, ["--inspect-socket", "stdin", "--inspect-background", "--size", "1280x800", "--theme", "dark"], {
  env: { ...process.env, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: join(stage, "rune-state") },
  stdio: ["pipe", "pipe", "inherit"],
});
writeFileSync(join(out, "rune.pid"), String(app.pid));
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
const tree = async () => { const s = await rpc("tree"); return { ...s, nodes: flatten(s.tree.accessibility) }; };
const byKey = (state, key) => state.nodes.find(n => n.key === key);
const wait = async (what, accept, ms = 30000) => {
  const deadline = performance.now() + ms;
  let state;
  do {
    state = await tree();
    const found = accept(state);
    if (found) return { state, found };
    await delay(100);
  } while (performance.now() < deadline);
  writeFileSync(join(out, "rune-timeout-tree.json"), JSON.stringify(state.tree, null, 2));
  throw Error(`Rune did not show ${what}`);
};
const press = async key => {
  for (let attempt = 0; attempt < 6; attempt++) {
    const state = await tree();
    const node = byKey(state, key);
    assert.ok(node?.description && node.actions?.includes("click"), `${key} click`);
    try { return await rpc("action", { revision: state.revision, key, action: "click", awaitFrame: true }); }
    catch (error) { if (!error.message.includes("stale tree revision")) throw error; await delay(50); }
  }
  throw Error(`${key} stayed stale`);
};
// Every control: a stable key, a role, a name and a description, and no key twice.
const CONTROL = new Set(["button", "menu-item", "menuitem", "tab", "link", "checkbox", "radio", "textbox", "switch"]);
const audits = {};
const audit = (phase, state) => {
  const controls = state.nodes.filter(n => CONTROL.has(n.role) || n.actions?.includes("click"));
  const keys = state.nodes.map(n => n.key).filter(Boolean);
  const dup = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];
  const bad = controls.filter(n => !n.key || !n.role || !n.name || !n.description).map(n => n.key ?? n.name ?? n.role);
  audits[phase] = { controls: controls.length, duplicates: dup, incomplete: bad,
    dashboard: controls.filter(n => /^(dashboard|checkout|checkouts|archive)-/.test(n.key ?? ""))
      .map(n => ({ key: n.key, role: n.role, name: n.name, description: n.description, states: n.states ?? [], actions: n.actions ?? [] })) };
  assert.deepEqual(dup, [], `${phase}: duplicate keys`);
  assert.deepEqual(bad, [], `${phase}: controls missing key, role, name or description`);
};
const axCheck = (phase, ids) => {
  if (!ax) return;
  let code = 0, text = "";
  try { text = execFileSync(ax, [String(app.pid), ...ids], { encoding: "utf8", timeout: 15000 }); }
  catch (e) { code = e.status ?? -1; text = e.stdout ?? ""; }
  writeFileSync(join(out, `ax-${phase}.json`), text);
  log("ax", { phase, code, ids: ids.length });
};
const runeSnap = async (name, state) => {
  await rpc("snap", { path: join(out, `rune-${name}.png`) });
  writeFileSync(join(out, `rune-${name}-tree.json`), JSON.stringify(state.tree, null, 2));
  audit(name, state);
};

// The Electron renderer, unchanged by this PR, served from this tree's build.
const gateway = spawn(join(root, "bin/rex-effort"), ["serve", "--http"], {
  env: { ...process.env, REX_EFFORT_HTTP_PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
});
const require = createRequire(join(root, "apps/desktop/package.json"));
const { chromium } = require("playwright-core");
let browser, context;
try {
  for (let i = 0; ; i++) {
    try { await fetch(`http://127.0.0.1:${port}/`); break; }
    catch { if (i > 80) throw Error("gateway did not start"); await delay(150); }
  }
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2,
    colorScheme: "dark", recordVideo: { dir: out, size: { width: 1280, height: 800 } } });
  const page = await context.newPage();
  const webSnap = async name => {
    await page.screenshot({ path: join(out, `electron-${name}.png`) });
    writeFileSync(join(out, `electron-${name}-aria.yml`), await page.locator("body").ariaSnapshot());
  };

  await rpc("hello");
  if (process.env.PROOF_RECORD === "1") await rpc("record.start", { path: join(out, "rune.mp4"), fps: 24, maxDuration: 180 });
  // The staged session must show in Rune's sidebar before anything is recorded as proof.
  const { found: row } = await wait("the staged Atlas session in the sidebar", s =>
    s.nodes.find(n => n.key?.startsWith("session:") && n.key.endsWith(`:${atlas}`)), 30000);
  const host = row.key.slice("session:".length, -(atlas.length + 1));
  const k = (purpose, effort = atlas) => `${purpose}:${host}:${effort}`;
  log("sidebar", { row: row.key, name: row.name });
  const before = verify();
  log("before", before);

  // 1. Dashboard: Atlas's page, its project's map.
  await page.goto(`http://127.0.0.1:${port}/local/${encodeURIComponent(atlas)}`);
  await page.getByText("Checkouts", { exact: true }).first().waitFor({ timeout: 30000 });
  await page.getByText("handover", { exact: true }).first().waitFor({ timeout: 30000 });
  await press(row.key);
  const lane = (s, path) => s.nodes.find(n => n.key?.startsWith("checkout-lane:") && (n.description ?? "").startsWith(path + " "));
  const { state: dash } = await wait("the project's lanes", s =>
    ["app", "w/login", "w/api", "w/handover"].every(p => lane(s, `${stage}/${p}`)), 30000);
  await delay(400);
  await webSnap("1-dashboard");
  await runeSnap("1-dashboard", dash);
  log("dashboard", { glance: byKey(dash, k("dashboard-glance"))?.description ?? null });
  axCheck("1-dashboard", [k("dashboard-more"), k("dashboard-sweep"), k("dashboard-retire"),
    k("checkouts-scope-project"), k("checkouts-scope-effort")]);

  // 2. Ownership: the shared main checkout is one lane; each worktree names its own effort.
  const owners = Object.fromEntries(["app", "w/login", "w/api", "w/handover"].map(p => [p, lane(dash, `${stage}/${p}`).description.slice(stage.length + 1)]));
  log("owners", owners);
  assert.match(owners.app, new RegExp(`Known to ${atlas}, ${beacon}`));
  assert.match(owners["w/login"], new RegExp(`Made by a burst of ${atlas}`));
  assert.match(owners["w/api"], new RegExp(`Made by a burst of ${beacon}`));
  await page.getByRole("button", { name: "This effort" }).or(page.getByRole("radio", { name: "This effort" })).or(page.getByRole("tab", { name: "This effort" })).first().click();
  await press(k("checkouts-scope-effort"));
  const { state: scoped } = await wait("Atlas's lanes only", s => !lane(s, `${stage}/w/api`) && lane(s, `${stage}/w/login`));
  await delay(400);
  await webSnap("2-this-effort");
  await runeSnap("2-this-effort", scoped);
  await page.getByRole("button", { name: "Project" }).or(page.getByRole("radio", { name: "Project" })).or(page.getByRole("tab", { name: "Project" })).first().click();
  await press(k("checkouts-scope-project"));
  await wait("the project's lanes again", s => lane(s, `${stage}/w/api`));

  // 3. Archive preview: the engine's dry run, without other efforts' worktrees.
  await page.getByRole("button", { name: "More actions" }).first().click();
  await page.getByRole("menuitem", { name: "Archive effort" }).click();
  await page.getByRole("region", { name: "What Archive does" }).or(page.getByLabel("What Archive does")).first().waitFor({ timeout: 30000 });
  await press(k("dashboard-more"));
  await press(k("dashboard-menu-archive-effort"));
  const items = (s, prefix) => s.nodes.filter(n => n.key?.startsWith(`${prefix}:${host}:${atlas}:`)).map(n => n.name);
  const { state: previewed } = await wait("Archive's preview", s => items(s, "archive-step").length > 0, 30000);
  await delay(400);
  await webSnap("3-archive-preview");
  await runeSnap("3-archive-preview", previewed);
  const kept = items(previewed, "archive-kept-item");
  log("preview", { steps: items(previewed, "archive-step"), kept, confirm: byKey(previewed, k("archive-confirm"))?.description });
  assert.ok(kept.every(t => !t.includes("/w/api") && !t.includes("/w/handover")), "no foreign worktree kept or removed");
  axCheck("3-archive-preview", [k("archive-dialog"), k("archive-cancel"), k("archive-confirm"), k("archive-steps")]);

  // 4. The Board changes under the open preview: Worker C starts in Atlas. Both read it again.
  const changedAt = performance.now();
  execFileSync(join(stage, "change.sh"), { encoding: "utf8", timeout: 15000 });
  log("changed", { block: "Worker C" });
  let stale = null;
  const { state: reread } = await wait("the preview read again", s => {
    const alert = byKey(s, k("archive-stale"));
    const confirm = byKey(s, k("archive-confirm"));
    stale ??= alert ? { at: +((performance.now() - changedAt) / 1000).toFixed(2), text: alert.name, confirm: confirm?.description,
      disabled: (confirm?.states ?? []).includes("disabled"), clickable: (confirm?.actions ?? []).includes("click"), journaled: journaled() } : null;
    return items(s, "archive-step").some(t => t.includes("Worker C")) && !byKey(s, k("archive-stale"));
  }, 40000);
  // Changed after the preview: Confirm refused the stale preview, and nothing was sent.
  if (stale) assert.ok(stale.disabled && !stale.clickable && stale.journaled === 0, `stale Confirm refused: ${JSON.stringify(stale)}`);
  else log("stale-unseen", { note: "the re-read beat the 100 ms poll; the unit tests cover the refusal" });
  assert.equal(journaled(), 0, "no upkeep.apply before the fresh preview is confirmed");
  await page.getByText(/Worker C/).first().waitFor({ timeout: 40000 });
  await delay(400);
  await webSnap("4-preview-changed");
  await runeSnap("4-preview-changed", reread);
  log("reread", { stale, steps: items(reread, "archive-step"), confirm: byKey(reread, k("archive-confirm"))?.description });
  axCheck("4-preview-changed", [k("archive-dialog"), k("archive-cancel"), k("archive-confirm")]);

  // 5. Confirm the fresh preview in one client; the other cancels first, so one write is sent.
  if (confirmer !== "rune") {
    await press(k("archive-cancel"));
    await wait("Rune's dialog closed", s => !byKey(s, k("archive-dialog")));
  }
  if (confirmer !== "electron") await page.getByRole("button", { name: "Cancel" }).click();
  if (confirmer === "rune") {
    const confirmedAt = performance.now();
    await press(k("archive-confirm"));
    const { state: done } = await wait("Archive effort done", s => byKey(s, k("archive-done")) || byKey(s, k("archive-outcomes")) || byKey(s, k("archive-failure")), 120000);
    log("confirmed", { by: "rune", seconds: +((performance.now() - confirmedAt) / 1000).toFixed(2),
      done: items(done, "archive-done-item"), outcomes: items(done, "archive-outcome"), failure: byKey(done, k("archive-failure"))?.name ?? null });
    assert.ok(byKey(done, k("archive-done")), "the fresh preview archived");
    await delay(400);
    await webSnap("5-confirmed");
    await runeSnap("5-confirmed", done);
    axCheck("5-confirmed", [k("archive-done"), k("archive-close")]);
    await press(k("archive-close"));
  } else if (confirmer === "electron") {
    const confirmedAt = performance.now();
    await page.getByRole("dialog").getByRole("button", { name: "Archive effort" }).click();
    await page.getByText("Archive effort done").first().waitFor({ timeout: 120000 });
    log("confirmed", { by: "electron", seconds: +((performance.now() - confirmedAt) / 1000).toFixed(2) });
    await delay(400);
    await webSnap("5-confirmed");
    await runeSnap("5-confirmed", await tree());
  } else {
    await press(k("archive-cancel"));
    const { state: closed } = await wait("the dialog closed", s => !byKey(s, k("archive-dialog")));
    await delay(300);
    await webSnap("5-cancelled");
    await runeSnap("5-cancelled", closed);
    log("cancelled");
  }

  // 6. What Archive left: Beacon's worktrees, branches' folders and blocks are as they were.
  await delay(2000);
  const after = verify();
  writeFileSync(join(out, "verify.json"), JSON.stringify({ confirmer, before, after }, null, 2));
  log("after", after);
  for (const d of ["app", "w/api", "w/handover", "w/login"]) assert.ok(after.folders.includes(d), `${d} kept on disk`);
  for (const d of ["w/api", "w/handover", "w/login"]) assert.ok(after.worktrees.includes(d), `${d} still a worktree`);
  assert.deepEqual(after.beacon_blocks, before.beacon_blocks, "Beacon's blocks untouched");
  assert.deepEqual(after.login_changes, before.login_changes, "Atlas's own worktree keeps its draft");
  if (confirmer === "none") assert.ok(after.atlas_blocks?.includes("Atlas lead"), "nothing archived");
  await webSnap("6-after");
  await runeSnap("6-after", await tree());
  writeFileSync(join(out, "audit.json"), JSON.stringify(audits, null, 2));
} finally {
  if (process.env.PROOF_RECORD === "1") await rpc("record.stop").catch(e => log("record-stop-error", { message: e.message }));
  await rpc("quit").catch(() => app.kill());
  await context?.close().catch(() => {});
  await browser?.close();
  gateway.kill("SIGTERM");
  await delay(800);
  if (app.exitCode === null) app.kill();
  lines.close();
  const video = readdirSync(out).find(f => f.endsWith(".webm") && f !== "electron.webm");
  if (video) renameSync(join(out, video), join(out, "electron.webm"));
}
