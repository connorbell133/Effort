// node capture.mjs RENDERER_DIR ENGINE_JSON PREFIX [mode]  — mode "start-failure": an unrefused check, then a failed start.
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
const require = createRequire("/opt/node22/lib/node_modules/playwright/");
const { chromium } = require("playwright");
const [out, jsonPath, prefix, mode] = process.argv.slice(2);
const tree = out.replace(/\/apps\/desktop\/out\/renderer$/, "");
const { fixtureBridge } = await import(tree + "/engine/node/src/shared/fixtureBridge.ts");
const fixtures = await import(tree + "/engine/node/src/shared/fixtures.ts");
const eng = JSON.parse(readFileSync(jsonPath, "utf8"));
const before = mode === "start-failure" ? JSON.parse(readFileSync("/tmp/proof/main-tree.json", "utf8")) : eng;
const home = fixtures.board("Demo");
home.blocks[0].checkout = eng.checkout;
home.checkouts = [{ ...home.checkouts[0], path: eng.checkout, main: "/Users/you/Effort", kind: "worktree", branch: "qa" }];
const origin = "https://burst-proof.invalid";
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const page = await browser.newPage({ viewport: { width: 1100, height: 820 }, deviceScaleFactor: 2, colorScheme: "light" });
await page.route("**/*", route => {
  const url = new URL(route.request().url()), path = resolve(out, "." + url.pathname);
  return url.origin === origin && path.startsWith(out + "/") && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
});
await page.exposeFunction("bridgeCall", async (name, ...args) => {
  if (name === "burstCheck") {
    const real = await fixtureBridge.burstCheck(...args);
    return { ...real, layout: (mode === "start-failure" ? { ...before.check.layout, checkout: eng.checkout } : eng.check.layout) };
  }
  if (name === "burst") return { ...eng.launched, effort: "Demo", requestId: args[1].requestId };
  if (name === "operationLookup") return null;
  return fixtureBridge[name]?.(...args);
});
await page.addInitScript(methods => {
  window.rexEffort = Object.fromEntries(methods.map(name => [name, (...args) => window.bridgeCall(name, ...args)]));
  window.rexEffort.onChange = () => () => {};
  window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
}, Object.keys(fixtureBridge));
page.on("console", m => m.type() === "error" && console.log("console:", m.text().slice(0, 300)));
page.on("pageerror", e => console.log("pageerror:", e.message.slice(0, 300)));
await page.goto(origin + "/index.html#/local/Demo");
await page.waitForTimeout(3000); await page.screenshot({ path: "/tmp/proof/shots/debug.png" });
await page.getByRole("button", { name: "Burst", exact: true }).first().click();
const dialog = page.getByRole("dialog");
await dialog.getByLabel("Task", { exact: true }).fill("Fix the flaky burst test");
await dialog.getByRole("combobox", { name: "Checkout" }).click();
await page.getByRole("option", { name: eng.checkout }).click();
await page.waitForTimeout(1200);
await page.screenshot({ path: `/tmp/proof/shots/${prefix}-check.png` });
const start = dialog.getByRole("button", { name: /Start burst/ });
console.log(prefix, "Start enabled:", await start.isEnabled());
if (await start.isEnabled()) {
  await start.click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `/tmp/proof/shots/${prefix}-start.png` });
}
await browser.close();
