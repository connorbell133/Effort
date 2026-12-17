// Live Settings proof, Rune against the Electron renderer on one private owner. Rune runs in the
// background (--inspect-background) and takes input only through its inspector. The renderer Electron
// shows is served by a private gateway on a spare port and driven in headless Chromium. Neither
// touches focus, the clipboard or a permission dialog. Source the stage's env.sh (stage.sh) first.
//
//   node live.mjs PORT BUILT_ROOT
//
// BUILT_ROOT is a checkout whose engine, gateway and renderer are built (bin/rex-effort serve
// --http works there) and which has apps/desktop's playwright-core. Every value is read back from
// the stage's own config through the engine; nothing reads or writes ~/.rex-effort.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const { SETTINGS_STAGE: stage, SETTINGS_EFFORT: effort } = process.env;
assert.match(stage ?? "", /^\/tmp\/eft364\.[^/]+$/);
assert.ok(process.env.REX_EFFORT_HOME?.startsWith(stage), "a private REX_EFFORT_HOME");
const port = Number(process.argv[2]);
assert.ok(port > 1024 && port !== 5199, "a spare port, never the dev gateway's");
const built = process.argv[3];
const out = join(stage, "evidence");
mkdirSync(out, { recursive: true });
const binary = process.env.SETTINGS_RUNE ?? fileURLToPath(new URL("../../target/debug/effort-rune", import.meta.url));
const started = performance.now();
const results = [];
const log = (event, fields = {}) => {
  const line = { t: +((performance.now() - started) / 1000).toFixed(2), event, ...fields };
  results.push(line);
  console.log(JSON.stringify(line));
};
const CAP = "Max parallel checkouts";
const effortFile = join(stage, "config/efforts", `${effort}.json`);
const savedCap = () => JSON.parse(readFileSync(effortFile, "utf8")).burst?.checkout_policy?.max_checkouts;
const cli = (...args) => execFileSync(join(built, "bin/rex-effort"), ["-e", effort, ...args], { encoding: "utf8", timeout: 20000 });
const project = () => JSON.parse(cli("project-config"));
const until = async (what, test, ms = 20000) => {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) { if (await test()) return; await delay(100); }
  throw Error(`never saw ${what}`);
};

// ---- Rune, through its inspector --------------------------------------------------------------
const app = spawn(binary, ["--inspect-socket", "stdin", "--inspect-background", "--size", "1280x800", "--theme", "dark"], {
  env: { ...process.env, EFFORT_RUNE_ENGINE: "installed", EFFORT_RUNE_STATE: join(stage, "rune-state") },
  stdio: ["pipe", "pipe", "inherit"],
});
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
const node = async key => (await tree()).nodes.find(n => n.key === key);
const k = purpose => `${purpose}:local:${effort}`;
const input = event => rpc("input", { event, awaitFrame: true });
const focus = key => rpc("input", { event: { focus_key: key }, awaitFrame: true });
const key = name => input({ type: "key", name });
const typeInto = async (field, text) => {
  await focus(field);
  const now = (await node(field))?.value ?? "";
  for (let i = 0; i < now.length + 2; i++) await key("Backspace");
  await input({ type: "type", text, every: 0.01 });
};
const press = async (key, action = "click") => {
  for (let attempt = 0; attempt < 6; attempt++) {
    const state = await tree();
    const found = state.nodes.find(n => n.key === key);
    assert.ok(found?.actions?.includes(action), `${key} ${action}`);
    try { return await rpc("action", { revision: state.revision, key, action, awaitFrame: true }); }
    catch (error) { if (!error.message.includes("stale tree revision")) throw error; await delay(50); }
  }
  throw Error(`${key} stayed stale`);
};
const runeSees = (what, test, ms) => until(`Rune ${what}`, async () => test(await tree()), ms);
const runeSnap = async name => {
  await rpc("snap", { path: join(out, `rune-${name}.png`) });
  writeFileSync(join(out, `rune-${name}-tree.json`), JSON.stringify((await rpc("tree")).tree, null, 2));
};
const by = (state, key) => state.nodes.find(n => n.key === key);

// ---- The renderer, in headless Chromium -------------------------------------------------------
const gateway = spawn(join(built, "bin/rex-effort"), ["serve", "--http"], {
  env: { ...process.env, REX_EFFORT_HTTP_PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
});
const { chromium } = createRequire(join(built, "apps/desktop/package.json"))("playwright-core");
let browser;
try {
  for (let i = 0; ; i++) {
    try { await fetch(`http://127.0.0.1:${port}/`); break; }
    catch { if (i > 80) throw Error("gateway did not start"); await delay(150); }
  }
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: "dark" });
  const page = await context.newPage();
  const webSnap = async (name, at = page) => {
    await at.screenshot({ path: join(out, `electron-${name}.png`) });
    writeFileSync(join(out, `electron-${name}-aria.yml`), await at.locator("body").ariaSnapshot());
  };
  await page.goto(`http://127.0.0.1:${port}/settings/agents?effort=${encodeURIComponent(effort)}`);
  const webCap = page.getByRole("textbox", { name: CAP, exact: true });
  await webCap.waitFor({ timeout: 30000 });

  await rpc("hello");
  await runeSees("the Settings button", s => by(s, "settings"));
  await press("settings");
  await runeSees("the stage's effort", s => by(s, k("settings-effort")));
  await press(k("settings-effort"));
  await runeSees("the cap field", s => by(s, k("cap-input")) && by(s, k("project-name")), 30000);
  await runeSnap("1-open");
  await webSnap("1-open");
  log("open", { saved: savedCap() ?? null });

  // EFT-331: Rune holds a draft while Electron saves. Leaving the field writes nothing.
  await typeInto(k("cap-input"), "5");
  await webCap.fill("3");
  await webCap.press("Enter");
  await until("Electron's 3 saved", () => savedCap() === 3);
  await runeSees("the changed-elsewhere notice", s => by(s, k("cap-elsewhere")));
  const runeNotice = by(await tree(), k("cap-elsewhere")).name;
  await runeSnap("2-conflict");
  await focus("settings-heading");
  await delay(1500);
  const afterBlur = await tree();
  assert.equal(savedCap(), 3, "leaving the field wrote nothing");
  assert.equal(by(afterBlur, k("cap-input")).value, "5", "the draft stays");
  assert.ok(by(afterBlur, k("cap-elsewhere")), "the notice stays");
  log("blur-kept-newer", { saved: savedCap(), runeDraft: "5", runeNotice });
  await runeSnap("3-after-blur");
  await focus(k("cap-input"));
  await key("Enter");
  await until("Rune's 5 saved by Enter", () => savedCap() === 5);
  await until("Electron to show 5", async () => (await webCap.inputValue()) === "5");
  log("enter-chose-draft", { saved: savedCap() });

  // The mirror: Electron holds the draft while Rune saves.
  await webCap.click();
  await webCap.fill("7");
  await typeInto(k("cap-input"), "4");
  await key("Enter");
  await until("Rune's 4 saved", () => savedCap() === 4);
  const webNotice = page.getByRole("status").filter({ hasText: "Changed elsewhere to 4" });
  await webNotice.waitFor({ timeout: 20000 });
  const electronNotice = (await webNotice.innerText()).trim();
  await webSnap("2-conflict");
  await webCap.press("Tab");
  await delay(1500);
  assert.equal(savedCap(), 4, "Electron's Tab wrote nothing either");
  await webCap.click();
  await webCap.press("Escape");
  assert.equal(await webCap.inputValue(), "4");
  log("mirror", { saved: savedCap(), electronNotice, runeNotice,
    sameWords: electronNotice.replaceAll("4", "N") === runeNotice.replaceAll("3", "N") });

  // Invalid input: refused by each client with the same words, never sent.
  await typeInto(k("cap-input"), "-1");
  await key("Enter");
  await runeSees("the invalid-input problem", s => by(s, k("cap-problem")));
  const runeInvalid = by(await tree(), k("cap-problem")).name;
  await webCap.fill("-1");
  await webCap.press("Enter");
  const webInvalid = page.getByRole("alert").filter({ hasText: "is below 0" });
  await webInvalid.waitFor();
  const electronInvalid = (await webInvalid.innerText()).trim();
  assert.equal(savedCap(), 4);
  log("invalid", { runeInvalid, electronInvalid, same: runeInvalid === electronInvalid, saved: savedCap() });
  await runeSnap("4-invalid");
  await webSnap("3-invalid");

  // A save the engine refuses: the effort's config cannot be written.
  chmodSync(effortFile, 0o400);
  chmodSync(join(stage, "config/efforts"), 0o500);
  let runeRefused, electronRefused;
  try {
    await typeInto(k("cap-input"), "6");
    await key("Enter");
    await runeSees("the engine's refusal", s => by(s, k("cap-problem"))?.name?.startsWith(`Could not change ${CAP}:`));
    runeRefused = by(await tree(), k("cap-problem")).name;
    await runeSnap("5-refused");
    await webCap.fill("6");
    await webCap.press("Enter");
    const toast = page.getByText(`Could not change ${CAP}`).first();
    await toast.waitFor({ timeout: 20000 });
    electronRefused = (await toast.locator("xpath=..").innerText()).trim();
    await webSnap("4-refused");
  } finally {
    chmodSync(join(stage, "config/efforts"), 0o700);
    chmodSync(effortFile, 0o600);
  }
  assert.equal(savedCap(), 4, "the refused save left the value");
  log("refused", { runeRefused, electronRefused, saved: savedCap() });

  // Reset, from each client in turn.
  await focus("settings-heading");
  await press(k("cap-reset"));
  await until("Rune's reset", () => savedCap() === undefined);
  await until("Electron to show the reset", async () => (await webCap.inputValue()) === "");
  await webCap.fill("2");
  await webCap.press("Enter");
  await until("Electron's 2", () => savedCap() === 2);
  await runeSees("Electron's 2 in Rune", s => by(s, k("cap-input"))?.value === "2");
  await page.getByRole("button", { name: `Reset ${CAP}` }).click();
  await until("Electron's reset", () => savedCap() === undefined);
  await runeSees("Electron's reset in Rune", s => by(s, k("cap-input"))?.value === "" && !by(s, k("cap-reset")));
  log("reset", { saved: savedCap() ?? null });

  // EFT-290: Project setup. Electron saves while Rune holds an edit; Rune asks before replacing it.
  const before = project();
  const projectPage = await context.newPage();
  await projectPage.goto(`http://127.0.0.1:${port}/projects/${encodeURIComponent(before.key)}`);
  const webName = projectPage.getByRole("textbox", { name: "Project name", exact: true });
  await webName.waitFor({ timeout: 30000 });
  await typeInto(k("project-name"), "Rune name");
  await webName.fill("Electron name");
  await projectPage.getByRole("button", { name: "Save project setup" }).click();
  await until("Electron's name saved", () => project().name === "Electron name");
  await runeSees("the setup notice", s => by(s, k("setup-elsewhere")));
  const state = await tree();
  assert.ok(by(state, k("setup-save")).states?.includes("disabled"), "Save waits for a choice");
  assert.equal(by(state, k("project-name")).value, "Rune name");
  const runeSetupNotice = by(state, k("setup-elsewhere")).name ?? "";
  await runeSnap("6-setup-conflict");
  await press(k("setup-keep-edits"));
  await press(k("setup-save"));
  await until("Rune's name saved over it", () => project().name === "Rune name");
  const after = project();
  // The mirror: Electron's form holds an edit while Rune saves.
  await webName.fill("Electron draft");
  await typeInto(k("project-name"), "Rune again");
  await press(k("setup-save"));
  await until("Rune's second name", () => project().name === "Rune again");
  const webSetup = projectPage.getByRole("alert").filter({ hasText: "was saved somewhere else" });
  await webSetup.waitFor({ timeout: 20000 });
  await webSnap("5-setup-conflict", projectPage);
  log("setup", { revisions: [before.setup_revision, after.setup_revision, project().setup_revision],
    runeSetupNotice, electronSetupNotice: (await webSetup.innerText()).trim(), saved: project().name });

  // Escape leaves Settings and focus returns to its button.
  await focus("settings-heading");
  await key("Escape");
  await runeSees("Settings closed", s => !by(s, "settings-page") && by(s, "settings")?.states?.includes("focused"));
  log("closed");
  await context.close();
} finally {
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
  await browser?.close().catch(() => {});
  gateway.kill();
  await rpc("quit").catch(() => app.kill());
  await delay(800);
  if (app.exitCode === null) app.kill();
  lines.close();
}
