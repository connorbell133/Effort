// Settings → Agents fields and scope (EFT-256, 257, 259, 260): Escape throws an edit away and keeps Settings open,
// Max parallel checkouts refuses what is not a whole number 0 or more, the edit scope survives a reload, and the effort picker
// lists only efforts.
// Run against the built renderer with CHROMIUM_PATH pointing to an installed Chromium.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const origin = "https://settings-agents-fixture.invalid";
const [demo] = await fixtureBridge.portfolio();
// Beside the fixture effort: a second effort, and a plain Rex session Effort does not manage (the Effort App's own).
let portfolio = [demo, { ...demo, name: "Side", session: "Side" }, { ...demo, name: "Effort App", session: "Effort App", effort: false }];
const writes = [];
let rejectWrite = false;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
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
    if (name === "portfolio") return structuredClone(portfolio);
    if (name === "configSet" || name === "configUnset" || name === "configPatch") writes.push([name, ...args]);
    if (rejectWrite && name === "configSet") throw Error("“Demo” is not a configured effort.");
    return fixtureBridge[name](...args);
  });
  await page.addInitScript((methods) => {
    window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
    window.rexEffort.onChange = () => () => {};
    window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
  }, Object.keys(fixtureBridge));

  const modal = page.locator("[data-app-modal]");
  const scopeTrigger = page.getByRole("combobox", { name: "Edit scope" });
  const cap = page.getByRole("textbox", { name: "Max parallel checkouts" });
  const command = page.getByRole("textbox", { name: "Command" });
  const hash = () => page.evaluate(() => decodeURIComponent(location.hash));

  // EFT-347: a stale link shows Global and never selects the missing effort.
  await page.goto(`${origin}/index.html#/settings/agents?effort=does-not-exist`);
  await cap.waitFor();
  await page.getByRole("status").filter({ hasText: "Effort “does-not-exist” does not exist." }).waitFor();
  assert.equal((await scopeTrigger.textContent())?.trim(), "Global defaults (burst.json)");
  assert.equal((await page.getByRole("combobox", { name: "Effort", exact: true }).textContent())?.trim(), "Demo");

  if (process.env.SETTINGS_AGENTS_EVIDENCE) await modal.screenshot({ path: process.env.SETTINGS_AGENTS_EVIDENCE });
  const populatedPortfolio = portfolio;
  portfolio = [];
  await page.reload();
  await cap.waitFor();
  assert.equal((await scopeTrigger.textContent())?.trim(), "Global defaults (burst.json)");
  assert.equal(await page.getByRole("combobox", { name: "Effort", exact: true }).count(), 0);
  portfolio = populatedPortfolio;

  // EFT-259: an effort in the URL is that effort's scope, on first load and after a reload.
  await page.goto(`${origin}/index.html#/settings/agents?effort=Demo`);
  await page.reload();
  await cap.waitFor();
  assert.equal((await scopeTrigger.textContent())?.trim(), "This effort");
  await page.reload();
  await cap.waitFor();
  assert.equal((await scopeTrigger.textContent())?.trim(), "This effort", "a reload put the scope back to Global");

  // Changing scope changes the URL, and the URL brings the same scope back.
  await scopeTrigger.click();
  await page.getByRole("option", { name: "Global defaults (burst.json)" }).click();
  await page.waitForFunction(() => decodeURIComponent(location.hash).includes("scope=global"));
  assert.match(await hash(), /effort=Demo/);
  await page.reload();
  await cap.waitFor();
  assert.equal((await scopeTrigger.textContent())?.trim(), "Global defaults (burst.json)");
  await scopeTrigger.click();
  await page.getByRole("option", { name: "This effort" }).click();
  await page.waitForFunction(() => !decodeURIComponent(location.hash).includes("scope="));
  assert.equal((await scopeTrigger.textContent())?.trim(), "This effort");

  // EFT-260: the effort picker lists efforts only.
  await page.getByRole("combobox", { name: "Effort", exact: true }).click();
  await page.getByRole("option", { name: "Side" }).waitFor();
  const options = await page.getByRole("option").allTextContents();
  assert.deepEqual(options.map((o) => o.trim()), ["Demo", "Side"]);
  await page.keyboard.press("Escape");
  await page.getByRole("listbox").waitFor({ state: "detached" });
  assert.equal(await modal.count(), 1, "closing the picker closed Settings");

  // EFT-256: Escape in an edited field restores the saved value, writes nothing and keeps Settings open.
  for (const field of [cap, command]) {
    const saved = await field.inputValue();
    await field.click();
    await field.fill(saved + "9");
    await page.keyboard.press("Escape");
    assert.equal(await field.inputValue(), saved, "Escape kept the typed value");
    assert.equal(await modal.count(), 1, "the first Escape closed Settings");
    await field.evaluate((input) => input.blur());
    await page.waitForTimeout(300);
    assert.deepEqual(writes, [], "Escape wrote the discarded value");
  }

  // EFT-257: what is not a count of 0 or more is refused under the field and never written. EFT-275: each refusal
  // names its own fault; -1 is below 0, not "not a whole number".
  const refusals = { "-1": "-1 is below 0", "1.5": "1.5 is not a whole number", "1e20": "1e20 has characters other than digits", abc: "abc has characters other than digits" };
  for (const [bad, said] of Object.entries(refusals)) {
    await cap.fill(bad);
    await cap.press("Enter");
    await page.getByRole("alert").filter({ hasText: said }).waitFor();
    assert.equal(await cap.getAttribute("aria-invalid"), "true");
  }
  assert.deepEqual(writes, [], "a refused cap was written");
  // Typing again clears the refusal, even when what is typed is the saved value (which writes nothing).
  const savedCap = await cap.inputValue();
  await cap.click();
  await cap.press("End");
  await cap.pressSequentially("0");
  await cap.press("Backspace");
  assert.equal(await cap.inputValue(), savedCap);
  assert.equal(await page.getByRole("alert").filter({ hasText: "Not saved." }).count(), 0, "the refusal outlived new typing");
  assert.equal(await cap.getAttribute("aria-invalid"), null);
  await cap.press("Enter");
  await cap.fill("abc");
  await cap.press("Enter");
  await page.getByRole("alert").filter({ hasText: "abc has characters other than digits" }).waitFor();
  await cap.fill("3");
  await cap.press("Enter");
  await page.waitForFunction(() => !document.querySelector('[role=alert]')?.textContent?.includes("Not saved."));
  assert.deepEqual(writes, [["configSet", "Demo", "burst.checkout_policy.max_checkouts", "3", false]]);

  // With no field being edited, Escape closes Settings as before.
  await cap.focus();
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "detached" });

  // The effort can disappear between loading Settings and sending an edit.
  await page.goto(`${origin}/index.html#/settings/agents?effort=Demo`);
  await cap.waitFor();
  rejectWrite = true;
  await cap.fill("17");
  await cap.press("Enter");
  await page.getByText("Could not change Max parallel checkouts", { exact: true }).waitFor();
  await page.getByText(/“Demo” is not a configured effort/).waitFor();

  assert.deepEqual(errors, []);
  console.log("settings agents: ok");
} finally {
  await browser.close();
}
