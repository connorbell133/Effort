// The Start a burst dialog keeps a typed task when dismissed and starts with Cmd+Enter (EFT-264), and its pickers are
// one component that works alike by keyboard (EFT-272). Run against the built renderer with CHROMIUM_PATH pointing
// to an installed Chromium; BURST_DIALOG_EVIDENCE_DIR saves screenshots.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const evidence = process.env.BURST_DIALOG_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });
const origin = "https://burst-dialog.invalid";
const [summary] = await fixtureBridge.portfolio();
const task = "Fix the flaky sweep test\nand say why it flaked";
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
  const calls = [];
  await page.exposeFunction("fixtureCall", async (name, args) => {
    calls.push([name, ...args]);
    return fixtureBridge[name](...args);
  });
  await page.addInitScript((methods) => {
    window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
    window.rexEffort.onChange = () => () => {};
    window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
  }, Object.keys(fixtureBridge));
  await page.goto(`${origin}/index.html#/${summary.host}/${summary.name}`);
  const burstButton = page.getByRole("button", { name: "Burst", exact: true });
  const dialog = page.getByRole("dialog", { name: "Start a burst" });
  const field = dialog.getByLabel("Task", { exact: true });
  const shot = (name) => evidence ? dialog.screenshot({ path: join(evidence, name + ".png") }) : null;

  // Escape keeps the typed task, and focus still goes back to the Burst button.
  await burstButton.click();
  await field.fill(task);
  await shot("typed");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await burstButton.evaluate((b) => b === document.activeElement), true, "focus went back to Burst");
  await burstButton.click();
  assert.equal(await field.inputValue(), task, "reopening restored the task");
  await shot("reopened");

  // Cancel discards it.
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await burstButton.click();
  assert.equal(await field.inputValue(), "", "Cancel discarded the task");

  // Every picker is the same component: a combobox that opens with the keyboard, moves with the arrows, picks with
  // Enter and closes with Escape without closing the dialog.
  const pickers = await dialog.getByRole("combobox").evaluateAll((els) => els.map((e) => [e.getAttribute("aria-label"), e.dataset.slot]));
  assert.equal(await dialog.locator("select").count(), 0, "no native select is left");
  assert.ok(pickers.some(([label]) => label === "Checkout"), "Checkout is a picker: " + JSON.stringify(pickers));
  assert.ok(pickers.every(([, slot]) => slot === "select-trigger"), JSON.stringify(pickers));
  const checkout = dialog.getByRole("combobox", { name: "Checkout", exact: true });
  await checkout.focus();
  await page.keyboard.press("ArrowDown");
  const listbox = page.getByRole("listbox");
  await listbox.waitFor();
  await shot("checkout-open");
  await page.keyboard.press("Escape");
  await listbox.waitFor({ state: "hidden" });
  assert.ok(await dialog.isVisible(), "Escape in a picker closes only the picker");
  await checkout.focus();
  await page.keyboard.press("Enter");
  await listbox.waitFor();
  await page.getByRole("option", { name: "Automatic" }).and(page.locator("[data-highlighted]")).waitFor();
  // Base UI moves focus into the list as it opens; a key pressed before that can be lost.
  await page.waitForFunction(() => document.activeElement?.closest("[role=listbox]"));
  await page.waitForTimeout(100);
  const options = await page.getByRole("option").allInnerTexts();
  assert.equal(options.at(-1).trim(), "Use another directory");
  for (const name of options.slice(1)) {
    await page.keyboard.press("ArrowDown");
    await page.getByRole("option", { name: name.trim(), exact: true }).and(page.locator("[data-highlighted]")).waitFor();
  }
  await page.keyboard.press("Enter");
  await listbox.waitFor({ state: "hidden" });
  assert.equal((await checkout.innerText()).trim(), "Use another directory");
  await dialog.getByLabel("Directory path").waitFor();
  await checkout.click();
  await page.getByRole("option", { name: "Automatic" }).click();
  assert.equal((await checkout.innerText()).trim(), "Automatic");

  // Cmd+Enter in the task starts the burst; plain Enter is a newline.
  await field.fill("Tidy the README");
  await field.press("Enter");
  assert.equal(await field.inputValue(), "Tidy the README\n");
  assert.equal(calls.filter(([name]) => name === "burst").length, 0, "plain Enter did not start a burst");
  await dialog.getByRole("button", { name: "Start burst", exact: true }).and(page.locator(":enabled")).waitFor();
  // The chord follows the platform the page reports: Cmd on a Mac, Ctrl elsewhere, and the other one does nothing.
  const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
  await field.press((mac ? "Control" : "Meta") + "+Enter");
  await page.waitForTimeout(300);
  assert.equal(calls.filter(([name]) => name === "burst").length, 0, "the other platform's chord did not start a burst");
  await field.press((mac ? "Meta" : "Control") + "+Enter");
  await dialog.waitFor({ state: "hidden" });
  const burst = calls.find(([name]) => name === "burst");
  assert.equal(burst?.[2].task, "Tidy the README");
  // A started burst clears the draft.
  await burstButton.click();
  assert.equal(await field.inputValue(), "");

  assert.deepEqual(errors, []);
  console.log("burst dialog: ok");
} finally {
  await browser.close();
}
