import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "/opt/node22/lib/node_modules/playwright/index.mjs";
const [, , out, shot, fixtures] = process.argv;
const { fixtureBridge } = await import(fixtures);
const origin = "https://toast-fixture.invalid";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 720 }, deviceScaleFactor: 2 });
page.setDefaultTimeout(15000);
await page.route("**/*", route => {
  const url = new URL(route.request().url()), path = resolve(out, "." + url.pathname);
  return url.origin === origin && path.startsWith(out + "/") && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
});
await page.exposeFunction("call", async (name, ...args) => {
  if (name === "newEffort") throw new Error("Error invoking remote method 'newEffort': Error: The directory /Users/you/Development/missing does not exist.");
  return fixtureBridge[name]?.(...args);
});
await page.addInitScript(methods => {
  window.rexEffort = Object.fromEntries(methods.map(n => [n, (...a) => window.call(n, ...a)]));
  window.rexEffort.onChange = () => () => {};
  window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
}, [...Object.keys(fixtureBridge), "newEffort"]);
await page.goto(origin + "/index.html");
await page.waitForTimeout(1500);
await page.evaluate(() => { location.hash = "#/new"; });
await page.waitForTimeout(800);
await page.getByPlaceholder("Payments v2").fill("Ledger");
await page.locator("#new-effort-dir").fill("/Users/you/Development/missing");
await page.keyboard.press("Escape");
await page.screenshot({ path: shot.replace(".png", "-form.png") });
await page.getByRole("button", { name: /Start effort/ }).click();
await page.getByText("Could not start the effort").waitFor();
await page.waitForTimeout(700);
await page.screenshot({ path: shot });
console.log(await page.getByText("Could not start the effort").locator("..").innerText());
await browser.close();
