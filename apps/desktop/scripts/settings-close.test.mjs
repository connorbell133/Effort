// Closing Settings goes straight back to the page that opened it (EFT-252), and a keyboard close does not leave the
// Settings tooltip on screen (EFT-75).
// Run against the built renderer with CHROMIUM_PATH pointing to an installed Chromium.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const origin = "https://settings-close-fixture.invalid";
// Every bridge call is slow, as a real engine's can be: a page that loads again on return shows it.
const CALL_MS = 500;
const [summary] = await fixtureBridge.portfolio();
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
    await new Promise((done) => setTimeout(done, CALL_MS));
    return fixtureBridge[name](...args);
  });
  await page.addInitScript((methods) => {
    window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
    window.rexEffort.onChange = () => () => {};
    window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
  }, Object.keys(fixtureBridge));
  await page.goto(`${origin}/index.html#/${summary.host}/${summary.name}`);
  await page.getByRole("heading", { name: "Checkouts" }).waitFor();
  await page.waitForTimeout(3 * CALL_MS); // the dashboard's own loads (handoff, notes, setup) settle
  const mainText = () => page.locator("[data-slot=sidebar-inset]").evaluateAll((insets) => insets.map((e) => e.innerText).join("\n"));
  const page0 = await mainText();
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  const visibleTooltips = () =>
    page.locator("[data-slot=tooltip-popup]").evaluateAll((popups) =>
      popups.filter((p) => getComputedStyle(p).opacity !== "0" && p.getBoundingClientRect().width > 0).map((p) => p.textContent));

  // Pointer close: the first frame without the modal already shows the dashboard as it was.
  await settings.click();
  await page.locator("[data-app-modal]").waitFor();
  await page.waitForTimeout(CALL_MS);
  const firstFrame = await page.evaluate(() => new Promise((done) => {
    document.querySelector('button[aria-label="Close"]').click();
    const tick = () => document.querySelector("[data-app-modal]")
      ? requestAnimationFrame(tick)
      : done([...document.querySelectorAll("[data-slot=sidebar-inset]")].map((e) => e.innerText).join("\n"));
    requestAnimationFrame(tick);
  }));
  assert.equal(firstFrame, page0, "closing Settings showed a blank or partial dashboard");

  // Keyboard close: focus returns to the Settings button without opening its tooltip, which nothing would close.
  await settings.click();
  await page.locator("[data-app-modal]").waitFor();
  await page.mouse.move(900, 500);
  await page.keyboard.press("Escape");
  await page.locator("[data-app-modal]").waitFor({ state: "detached" });
  assert.equal(await settings.evaluate((button) => button === document.activeElement), true, "focus went back to Settings");
  await page.waitForTimeout(700);
  assert.deepEqual(await visibleTooltips(), [], "the Settings tooltip stayed open after Esc");
  // Tabbing onto it afterwards still shows it.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(200);
  assert.deepEqual(await visibleTooltips(), ["Settings"]);

  assert.deepEqual(errors, []);
  console.log("settings close: ok");
} finally {
  await browser.close();
}
