// Project setup refuses values the engine would refuse and asks before discarding unsaved edits (EFT-266).
// Run against the built renderer with CHROMIUM_PATH pointing to an installed Chromium. Set PROJECT_SETUP_PROOF_DIR to
// also save screenshots of each state.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const proof = process.env.PROJECT_SETUP_PROOF_DIR;
const origin = "https://project-setup-fixture.invalid";
const projectKey = JSON.stringify(["local", "/Users/me/Notes"]);
const [summary] = await fixtureBridge.portfolio();
const config = {
  key: projectKey, host: "local", root: "/Users/me/Notes", name: "Notes", jj_enabled: false,
  folders: [{ path: "/Users/me/Notes", repo: "me/notes" }], linear_projects: [], burst: {}, conflicts: [],
};
const updates = [];
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const path = resolve(out, "." + url.pathname);
    return url.origin === origin && path.startsWith(out + "/") && existsSync(path)
      ? route.fulfill({ path })
      : route.fulfill({ status: 404, body: "" });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.exposeFunction("fixtureCall", async (name, args) => {
    if (name === "portfolio") return [{ ...summary, projectKey, projectName: "Notes" }];
    if (name === "projectConfig") return structuredClone(config);
    if (name === "projectConfigUpdate") { updates.push(args); return structuredClone(config); }
    return fixtureBridge[name]?.(...args);
  });
  await page.addInitScript((methods) => {
    window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
    window.rexEffort.onChange = () => () => {};
    window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
  }, [...Object.keys(fixtureBridge), "projectConfig", "projectConfigUpdate"]);
  await page.goto(`${origin}/index.html#/projects/${encodeURIComponent(projectKey)}`);
  const name = page.getByRole("textbox", { name: "Project name", exact: true });
  const folder = page.getByRole("textbox", { name: "Folder path", exact: true });
  const save = page.getByRole("button", { name: "Save project setup", exact: true });
  const snap = async (file) => {
    if (proof) await page.locator("form").first().screenshot({ path: join(proof, file) });
  };
  await name.waitFor();
  assert.equal(await name.inputValue(), "Notes");
  assert.ok(await save.isDisabled(), "nothing to save before an edit");

  const refused = async (input, reason, file) => {
    await page.getByText(reason, { exact: true }).waitFor();
    assert.equal(await input.getAttribute("aria-invalid"), "true");
    assert.match(await input.getAttribute("aria-describedby"), /problem/);
    assert.ok(await save.isDisabled(), `Save is disabled: ${reason}`);
    await page.getByText("Fix the fields marked above to save.", { exact: true }).waitFor();
    await snap(file);
  };
  await name.fill("");
  await refused(name, "Enter a project name.", "empty-name.png");
  await name.fill("x".repeat(300));
  await refused(name, "Use 128 characters or fewer (now 300).", "long-name.png");
  await name.fill("x".repeat(128));
  assert.ok(await save.isEnabled(), "128 characters is the engine's limit, not over it");
  await name.fill("Notes renamed");
  assert.equal(await name.getAttribute("aria-invalid"), null);
  await folder.fill("relative/path");
  await refused(folder, "Use a full path that starts with /.", "relative-folder.png");
  await folder.fill("/Users/me/Notes");
  assert.ok(await save.isEnabled());
  await snap("valid-edit.png");

  // Leaving with an unsaved edit asks first. Keep editing stays with the draft.
  // Leaving means opening the effort from the sidebar, as a person would.
  const leave = () => page.locator('[data-sidebar="sidebar"]').getByText(summary.name, { exact: true }).first().click();
  await leave();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText("Discard project setup edits?", { exact: true }).waitFor();
  await page.waitForTimeout(300); // let the popup finish fading in for the screenshot
  if (proof) await page.screenshot({ path: join(proof, "leave-prompt.png") });
  await dialog.getByRole("button", { name: "Keep editing", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.match(page.url(), /#\/projects\//);
  assert.equal(await name.inputValue(), "Notes renamed");

  // Discard edits leaves; nothing was ever sent to the engine.
  await leave();
  await dialog.getByRole("button", { name: "Discard edits", exact: true }).click();
  await page.waitForURL(new RegExp(`#/local/${summary.name}`));
  assert.deepEqual(updates, []);

  // With no edits, leaving does not ask.
  await page.goto(`${origin}/index.html#/projects/${encodeURIComponent(projectKey)}`);
  await name.waitFor();
  await leave();
  await page.waitForURL(new RegExp(`#/local/${summary.name}`));
  assert.equal(await dialog.count(), 0);
  // The desktop window is never held open by a silent cancelled unload (Electron shows no browser prompt).
  await page.goto(`${origin}/index.html#/projects/${encodeURIComponent(projectKey)}`);
  await name.fill("Unsaved again");
  const prompted = [];
  page.on("dialog", (d) => { prompted.push(d.type()); void d.dismiss(); });
  await page.close({ runBeforeUnload: true });
  await new Promise((done) => setTimeout(done, 500));
  assert.deepEqual(prompted, []);
  assert.ok(page.isClosed(), "closing with an unsaved edit is not silently cancelled");
  assert.deepEqual(errors, []);
  console.log("project setup validation and leave prompt: ok");
} finally {
  await browser.close();
}
