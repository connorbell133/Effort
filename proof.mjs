// node proof.mjs <tree> <renderer dir> <out prefix>
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
const [tree, rendererDir, prefix] = process.argv.slice(2);
const home = mkdtempSync(join(tmpdir(), "proof-home-"));
const repo = join(home, "repo");
mkdirSync(repo); mkdirSync(join(home, "efforts"));
execFileSync("git", ["init", "-q", repo]);
writeFileSync(join(home, "efforts", "Demo.json"), JSON.stringify({ session: "Demo", project: { host: "local", root: repo } }));
process.env.REX_EFFORT_HOME = home; process.env.REX_EFFORT_STATE = join(home, "state"); process.env.HOME = home;
const { chromium } = createRequire("/opt/node22/lib/node_modules/playwright/")("playwright");
const { fixtureBridge } = await import(tree + "/engine/node/src/shared/fixtureBridge.ts");
const { runWorkflowOperation } = await import(tree + "/engine/node/src/engine/configEdits.ts");
const { runWorkflowOperation: read } = await import(tree + "/engine/node/src/engine/configReads.ts");
const out = resolve(rendererDir);
const origin = "https://proof-fixture.invalid";
const [demo0] = await fixtureBridge.portfolio();
const project = await read("project.config", { effort: "Demo" });
const demo = { ...demo0, projectKey: project.key, projectName: "Effort" };
const writes = [];
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1180, height: 860 }, deviceScaleFactor: 2 });
await context.route("**/*", (route) => {
  const url = new URL(route.request().url());
  const path = resolve(out, "." + url.pathname);
  return url.origin === origin && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
page.on("pageerror", (e) => console.error("pageerror", e.message));
await page.exposeFunction("fixtureCall", async (name, args) => {
  if (name === "portfolio") return [demo];
  if (args[0] === "nope") throw new Error("no effort named nope");
  if (name === "projectConfig") return read("project.config", { effort: "Demo" });
  if (name === "projectConfigUpdate") { writes.push(args[1]); return runWorkflowOperation("project.config.update", { effort: "Demo", changes: args[1] }); }
  if (name === "settings") return args[1] ? read("settings.global", {}) : read("settings", { effort: "Demo" });
  if (name === "profiles") {
    const stored = (await read("project.config", { effort: "Demo" })).burst.profiles?.["qa-s1-p"];
    const base = await fixtureBridge.profiles(...args);
    return stored ? [...base, { name: "qa-s1-p", default: false, agent: stored.agent ?? "claude", kind: stored.agent ?? "claude", command: stored.agent ?? "claude", model: null, effort: null, until: "report", place: "worktree", dir: null, skills: [], prompt: null, source: { agent: "project" } }] : base;
  }
  if (["configSet", "configPatch", "configUnset"].includes(name)) { writes.push([name, ...args]); }
  return fixtureBridge[name](...args);
});
await page.addInitScript((methods) => {
  window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
  window.rexEffort.onChange = () => () => {};
  window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
}, [...Object.keys(fixtureBridge), "projectConfig", "projectConfigUpdate"]);
const note = async (text) => page.evaluate((text) => {
  let el = document.getElementById("proof-note");
  if (!el) { el = document.createElement("pre"); el.id = "proof-note"; document.body.appendChild(el); }
  el.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:99999;max-width:560px;white-space:pre-wrap;font:12px ui-monospace,monospace;background:#111c;color:#fff;padding:8px 10px;border-radius:8px";
  el.textContent = text;
}, text);
const shot = (name) => page.screenshot({ path: `${prefix}-${name}.png` });
const projectsDir = join(home, "projects");
const { readdirSync } = await import("node:fs");
await runWorkflowOperation("project.config.update", { effort: "Demo", changes: { name: "Effort" } });
const file = () => join(projectsDir, readdirSync(projectsDir).find((n) => n.endsWith(".json")));
const original = JSON.parse(readFileSync(file(), "utf8"));

await page.goto(`${origin}/index.html#/projects/${encodeURIComponent(project.key)}`);
const nameField = page.getByRole("textbox", { name: "New profile name" });
await nameField.waitFor();
await nameField.scrollIntoViewIfNeeded();
const add = page.getByRole("button", { name: "Add profile" });
// Case-only duplicate of the starter's ui profile.
await nameField.fill("UI");
await page.waitForTimeout(300);
await note(`New profile name: "UI" (starter has "ui")\nAdd profile: ${await add.isEnabled() ? "enabled" : "disabled"}`);
await shot("case");
// EFT-333: add, edit harness, reset.
await nameField.fill("qa-s1-p");
await add.click();
await page.getByRole("button", { name: "Edit qa-s1-p profile" }).waitFor();
await page.getByRole("button", { name: "Edit qa-s1-p profile" }).click();
const harness = page.locator("#project-profile-qa-s1-p").getByRole("combobox", { name: "Harness" });
await harness.click();
await page.getByRole("option", { name: "codex", exact: true }).click();
await page.getByRole("button", { name: "Save for this project" }).click();
await page.waitForTimeout(800);
const edited = JSON.parse(readFileSync(file(), "utf8"));
await page.getByRole("button", { name: "Reset project profile" }).click();
await page.waitForTimeout(800);
const after = JSON.parse(readFileSync(file(), "utf8"));
const sameKeys = (a, b) => JSON.stringify(Object.keys(a).sort()) === JSON.stringify(Object.keys(b).sort());
const { deepStrictEqual } = await import("node:assert");
let same = true; try { deepStrictEqual(after, original); } catch { same = false; }
await page.getByRole("heading", { name: /Burst profiles/i }).first().scrollIntoViewIfNeeded().catch(() => {});
await note(`Add qa-s1-p → Harness codex → Save for this project → Reset project profile\nafter save:  legacy_resolved = ${JSON.stringify(edited.legacy_resolved ?? null)}\nafter reset: legacy_resolved = ${JSON.stringify(after.legacy_resolved ?? null)}, burst = ${JSON.stringify(after.burst)}\nproject file equals the original: ${same}`);
await shot("reset");
await browser.close();
