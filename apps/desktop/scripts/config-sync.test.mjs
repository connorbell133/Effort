// Two windows on the same project and settings, both talking to the real engine code (EFT-290, EFT-296, EFT-307):
// a save in one shows in the other when it has no edits, a stale Project setup save is refused and says so, what is
// stored is normalised and shown as stored, and a Settings field being edited says the saved value changed and,
// while it does, writes only on Enter (EFT-331).
// Run against the built renderer with CHROMIUM_PATH pointing to an installed Chromium. Set CONFIG_SYNC_PROOF_DIR to
// save screenshots of each state, and ENGINE_DIR to run the engine code of another checkout (its engine/node).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const engine = resolve(process.env.ENGINE_DIR || fileURLToPath(new URL("../../../engine/node", import.meta.url)));
const proof = process.env.CONFIG_SYNC_PROOF_DIR;
const origin = "https://config-sync-fixture.invalid";

const home = mkdtempSync(join(tmpdir(), "effort-config-sync-"));
const repo = join(home, "Effort");
mkdirSync(repo);
mkdirSync(join(home, "efforts"));
process.env.REX_EFFORT_HOME = home;
process.env.REX_EFFORT_STATE = join(home, "state");
const { fixtureBridge } = await import(pathToFileURL(join(engine, "src/shared/fixtureBridge.ts")).href);
const [demo] = await fixtureBridge.portfolio();
writeFileSync(join(home, "efforts", demo.name + ".json"), JSON.stringify({ session: demo.session, project: { host: "local", root: repo } }));
const { loadConfig } = await import(pathToFileURL(join(engine, "src/engine/core.ts")).href);
const { projectConfig, projectConfigUpdate } = await import(pathToFileURL(join(engine, "src/engine/projectConfig.ts")).href);
const edits = await import(pathToFileURL(join(engine, "src/engine/configEdits.ts")).href);
const reads = await import(pathToFileURL(join(engine, "src/engine/configReads.ts")).href);
const projectKey = projectConfig(loadConfig(demo.name)).key;
const savedCap = () => JSON.parse(readFileSync(join(home, "efforts", demo.name + ".json"), "utf8")).burst?.checkout_policy?.max_checkouts;
const stored = () => {
  const dir = join(home, "projects");
  return JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), "utf8"));
};

// What the desktop main process does: each call goes to the engine, and every window hears of a saved config.
const pages = [];
const tellEveryWindow = () => Promise.all(pages.map(page => page.evaluate(() => window.__changed({ config: true }))));
const scope = (effort, global) => (global ? { kind: "global" } : { kind: "effort", effort });
const engineCall = {
  portfolio: async () => [{ ...demo, projectKey, projectName: projectConfig(loadConfig(demo.name)).name }],
  projectConfig: async (effort) => projectConfig(loadConfig(effort)),
  projectConfigUpdate: async (effort, changes, _host, setupRevision) => {
    const saved = projectConfigUpdate(loadConfig(effort), changes, setupRevision);
    await tellEveryWindow();
    return saved;
  },
  settings: (effort, global) => (global ? reads.runWorkflowOperation("settings.global", {}) : reads.runWorkflowOperation("settings", { effort })),
  profiles: (effort) => reads.runWorkflowOperation("profiles", { effort }),
  configSet: async (effort, key, value, global) => {
    await edits.runWorkflowOperation("settings.editor.set", { scope: scope(effort, global), key, value });
    await tellEveryWindow();
  },
  configPatch: async (effort, key, fields, global) => {
    await edits.runWorkflowOperation("settings.editor.patch", { scope: scope(effort, global), key, fields });
    await tellEveryWindow();
  },
  configUnset: async (effort, key, global) => {
    await edits.runWorkflowOperation("settings.editor.unset", { scope: scope(effort, global), key });
    await tellEveryWindow();
  },
};

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
const errors = [];
async function open(context, hash) {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.exposeFunction("fixtureCall", async (name, args) =>
    name in engineCall ? engineCall[name](...args) : fixtureBridge[name]?.(...args));
  await page.addInitScript((methods) => {
    const listeners = new Set();
    window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
    window.rexEffort.onChange = (cb) => { listeners.add(cb); return () => listeners.delete(cb); };
    window.__changed = (change) => { for (const cb of listeners) cb(change); };
    window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
  }, [...new Set([...Object.keys(fixtureBridge), ...Object.keys(engineCall)])]);
  await page.goto(`${origin}/index.html#${hash}`);
  pages.push(page);
  return page;
}
const snap = async (page, file, locator) => {
  if (proof) await (locator ?? page).screenshot({ path: join(proof, file) });
};

try {
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, colorScheme: "dark" });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const path = resolve(out, "." + url.pathname);
    return url.origin === origin && path.startsWith(out + "/") && existsSync(path)
      ? route.fulfill({ path })
      : route.fulfill({ status: 404, body: "" });
  });
  const project = `/projects/${encodeURIComponent(projectKey)}`;
  const parts = (process.env.CONFIG_SYNC_PARTS ?? "stale,rules,settings").split(",");
  const a = await open(context, project);
  const b = await open(context, project);
  const field = (page, name) => page.getByRole("textbox", { name, exact: true });
  const save = (page) => page.getByRole("button", { name: "Save project setup", exact: true });
  const form = (page) => page.locator("form").first();
  await field(a, "Project name").waitFor();
  await field(b, "Project name").waitFor();

  // EFT-290. Tab A starts an edit; tab B saves a new name. A, with an edit, keeps it and is told the setup changed.
  if (parts.includes("stale")) {
  await field(a, "Project name").fill("qa-s1-A");
  await field(b, "Project name").fill("qa-s1-B");
  await save(b).click();
  await b.getByText("Project setup saved").first().waitFor();
  await a.waitForTimeout(500);
  await snap(a, "a-after-b-saved.png", form(a));
  assert.equal(stored().name, "qa-s1-B");
  await a.getByText(/was saved somewhere else after you started editing/).waitFor();
  assert.equal(await field(a, "Project name").inputValue(), "qa-s1-A", "the unsaved edit is kept");
  assert.ok(await save(a).isDisabled(), "a stale form cannot save over the newer setup");
  assert.equal(stored().name, "qa-s1-B");
  // A clean form elsewhere shows the new setup without a reload or focus.
  const c = await open(context, project);
  await field(c, "Project name").waitFor();
  await field(b, "Project name").fill("qa-s1-B2");
  await save(b).click();
  await c.waitForFunction(() => document.querySelector('[aria-label="Project name"]')?.value === "qa-s1-B2");
  await snap(c, "c-clean-refreshed.png", form(c));

  // Load saved setup discards A's edit; Keep my edits lets A save over it knowingly.
  await a.getByRole("button", { name: "Load saved setup" }).click();
  assert.equal(await field(a, "Project name").inputValue(), "qa-s1-B2");
  await field(a, "Project name").fill("qa-s1-A");
  await field(b, "Project name").fill("qa-s1-B3");
  await save(b).click();
  await a.getByRole("button", { name: "Keep my edits" }).click();
  await save(a).click();
  await a.getByText("Project setup saved").first().waitFor();
  assert.equal(stored().name, "qa-s1-A");
  await b.waitForFunction(() => document.querySelector('[aria-label="Project name"]')?.value === "qa-s1-A");
  }

  // EFT-296. Duplicates and unbounded text are marked beside their fields; Save waits until they are fixed.
  if (parts.includes("rules")) {
  await field(a, "Folder path").fill(repo);
  await a.getByRole("button", { name: "Add folder" }).click();
  await a.getByRole("textbox", { name: "Folder path" }).nth(1).fill(repo + "/");
  await a.getByRole("button", { name: "Add mapping" }).click();
  await field(a, "Linear project 1 ID").fill("x".repeat(2000));
  await field(a, "Linear project 1 name").fill("n".repeat(1000));
  await a.waitForTimeout(300);
  await snap(a, "a-duplicates.png", form(a));
  await a.getByText("Same folder as context folder 1.").waitFor();
  await a.getByText("Use 128 characters or fewer (now 2000).").waitFor();
  await a.getByText("Use 128 characters or fewer (now 1000).").waitFor();
  assert.ok(await save(a).isDisabled());
  // A missing folder is the engine's to judge (it is on the host): its refusal shows and nothing is stored.
  await a.getByRole("textbox", { name: "Folder path" }).nth(1).fill("/nonexistent/qa-s1/");
  await field(a, "Linear project 1 ID").fill("p1");
  await field(a, "Linear project 1 name").fill("Roadmap");
  await save(a).click();
  await a.getByText("Context folder 2 path: No folder exists at /nonexistent/qa-s1.").waitFor();
  await snap(a, "a-missing-folder.png", form(a));
  assert.equal(stored().folders.length, 1);
  // What is saved is the normalised setup, and the form shows exactly that.
  await a.getByRole("button", { name: "Remove context folder 2" }).click();
  await field(a, "Project name").fill("  qa-s1-pad  ");
  await field(a, "Folder path").fill(repo + "/");
  await field(a, "Linear prefixes (optional)").fill("APP, APP,,WEB");
  await save(a).click();
  await a.getByText("Project setup saved").first().waitFor();
  assert.deepEqual(stored().folders, [{ path: repo, prefixes: ["APP", "WEB"] }]);
  assert.equal(stored().name, "qa-s1-pad");
  await a.waitForFunction(() => document.getElementById("prefix-0")?.value === "APP, WEB");
  assert.equal(await field(a, "Project name").inputValue(), "qa-s1-pad");
  assert.equal(await field(a, "Folder path").inputValue(), repo);
  await snap(a, "a-saved-normalised.png", form(a));
  }

  // EFT-307. Settings → Agents in two windows: a clean field follows the other window's save; a field being edited
  // keeps its edit and says the saved value changed; leaving it then writes nothing, Enter writes it, Escape drops it.
  if (parts.includes("settings")) {
  const settings = `/settings/agents?effort=${demo.name}`;
  const s1 = await open(context, settings);
  const s2 = await open(context, settings);
  const cap = (page) => page.getByRole("textbox", { name: "Max parallel checkouts" });
  await cap(s1).waitFor();
  await cap(s2).waitFor();
  await cap(s1).fill("9");
  await cap(s1).press("Enter");
  await s2.waitForTimeout(1000);
  await snap(s2, "s2-after-s1-saved.png", s2.locator("#checkout-policy"));
  await s2.waitForFunction(() => document.querySelector('[aria-label="Max parallel checkouts"]')?.value === "9");
  await cap(s2).fill("3");
  await cap(s1).fill("5");
  await cap(s1).press("Enter");
  await s2.waitForTimeout(1000);
  await snap(s2, "s2-editing-after-s1-saved.png", s2.locator("#checkout-policy"));
  await s2.getByText(/Changed elsewhere to 5 while you were editing/).waitFor();
  assert.equal(await cap(s2).inputValue(), "3", "the edit in progress is kept");
  // EFT-331. Leaving the field while it says the value changed elsewhere writes nothing: the file keeps the newer value.
  await cap(s2).press("Tab");
  await s2.waitForTimeout(1000);
  await snap(s2, "s2-after-tab.png", s2.locator("#checkout-policy"));
  assert.equal(savedCap(), 5, "leaving the field does not write the stale draft");
  assert.equal(await cap(s2).inputValue(), "3", "the draft is kept after leaving the field");
  await s2.getByText(/Changed elsewhere to 5 while you were editing/).waitFor();
  // Enter, back in the field, writes the draft over the newer value: the person chose to.
  await cap(s2).focus();
  await cap(s2).press("Enter");
  await s1.waitForFunction(() => document.querySelector('[aria-label="Max parallel checkouts"]')?.value === "3");
  assert.equal(savedCap(), 3, "Enter saves the edit over the newer value");
  assert.equal(await s2.getByText(/Changed elsewhere/).count(), 0);
  // Escape takes the newer value and writes nothing.
  await cap(s2).fill("7");
  await cap(s1).fill("6");
  await cap(s1).press("Enter");
  await s2.getByText(/Changed elsewhere to 6 while you were editing/).waitFor();
  await cap(s2).press("Escape");
  assert.equal(await cap(s2).inputValue(), "6", "Escape takes the saved value");
  await cap(s2).press("Tab");
  await s2.waitForTimeout(500);
  assert.equal(savedCap(), 6, "Escape writes nothing");
  // A field focused but not edited follows the other window's save, says nothing, and Enter does not write it back.
  await cap(s2).focus();
  await cap(s1).fill("8");
  await cap(s1).press("Enter");
  await s2.waitForFunction(() => document.querySelector('[aria-label="Max parallel checkouts"]')?.value === "8");
  assert.equal(await s2.getByText(/Changed elsewhere/).count(), 0, "no notice without an edit");
  await cap(s2).press("Enter");
  await s2.waitForTimeout(500);
  assert.equal(savedCap(), 8, "Enter on an unedited field writes nothing back");
  }
  assert.deepEqual(errors, []);
  console.log("config sync between windows: ok");
} finally {
  await browser.close();
  rmSync(home, { recursive: true, force: true });
}
