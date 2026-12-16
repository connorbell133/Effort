// node proof.mjs <tree> <out prefix>
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const [tree, prefix] = process.argv.slice(2);
const home = mkdtempSync(join(tmpdir(), "proof347-")); mkdirSync(join(home, "efforts"));
process.env.REX_EFFORT_HOME = home; process.env.REX_EFFORT_STATE = join(home, "state");
const { chromium } = createRequire("/opt/node22/lib/node_modules/playwright/")("playwright");
const { fixtureBridge } = await import(tree + "/engine/node/src/shared/fixtureBridge.ts");
const { runWorkflowOperation } = await import(tree + "/engine/node/src/engine/configEdits.ts");
const out = resolve(tree + "/apps/desktop/out/renderer");
const origin = "https://proof347.invalid";
const [demo] = await fixtureBridge.portfolio();
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2 });
await context.route("**/*", (route) => {
  const url = new URL(route.request().url());
  const path = resolve(out, "." + url.pathname);
  return url.origin === origin && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
await page.exposeFunction("fixtureCall", async (name, args) => {
  if (name === "portfolio") return [demo];
  // A write to a name that is not an effort goes to the tree's real engine route, which refuses it.
  if (name === "configSet" && args[0] !== demo.name && !args[3])
    return runWorkflowOperation("settings.set", { scope: { kind: "effort", effort: args[0] }, key: args[1], value: args[2] });
  return fixtureBridge[name](...args);
});
await page.addInitScript((methods) => {
  window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
  window.rexEffort.onChange = () => () => {};
  window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
}, Object.keys(fixtureBridge));
await page.goto(`${origin}/index.html#/settings/agents?effort=qa-s1-nope`);
const cap = page.getByRole("textbox", { name: "Max parallel checkouts" });
await cap.waitFor();
await page.waitForTimeout(500);
await page.screenshot({ path: `${prefix}-agents.png` });
await cap.fill("3"); await cap.press("Enter");
await page.waitForTimeout(600);
await page.screenshot({ path: `${prefix}-edit.png` });
await page.goto(`${origin}/index.html#/settings/effort?effort=qa-s1-nope`); await page.reload();
await page.waitForTimeout(1200);
await page.screenshot({ path: `${prefix}-effort.png` });
await browser.close();
