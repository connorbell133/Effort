import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

// Run against the packaged renderer with CHROMIUM_PATH pointing to an installed Chromium.
const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const [summary] = await fixtureBridge.portfolio();
const portfolio = [
  { ...summary, name: "Effort lead", isProjectLead: true, projectKey: "/fixture/effort", projectName: "Effort" },
  { ...summary, name: "silent-oasis", session: "silent-oasis", effort: false, orchestrator: null },
  { ...summary, name: "past-effort", session: "past-effort", live: false, archived: "2026-12-01T00:00:00Z" },
];
const manyProjects = Array.from({ length: 24 }, (_, i) => ({
  ...portfolio[0], name: `Project ${i}`, projectKey: `/project/${i}`,
  projectName: i === 0 ? "Long project name ".repeat(16).trimEnd() : `Project ${i}`,
}));
const origin = "https://sidebar-fixture.invalid";
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
const failures = [];
try {
  for (const { viewport, crowded, empty } of [
    { viewport: { width: 800, height: 314 }, crowded: false },
    { viewport: { width: 1280, height: 800 }, crowded: false },
    { viewport: { width: 800, height: 314 }, crowded: true },
    { viewport: { width: 1280, height: 800 }, empty: true },
  ]) {
    const context = await browser.newContext({ viewport, colorScheme: "dark", reducedMotion: "reduce", serviceWorkers: "block" });
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const path = resolve(out, "." + url.pathname);
      if (url.origin !== origin || !path.startsWith(out + "/") || !existsSync(path)) {
        return route.fulfill({ status: 404, body: "" });
      }
      await route.fulfill({ path });
    });
    const page = await context.newPage();
    const rows = empty ? [] : crowded ? [...portfolio, ...manyProjects] : [...portfolio];
    const added = {
      ...portfolio[0], name: "payments-lead", session: "Payments lead",
      projectKey: '["local","/fixture/payments"]', projectName: "Payments",
    };
    let addCalls = 0;
    let confirmFolder = false;
    await page.exposeFunction("fixtureAddProject", () => {
      addCalls++;
      if (!confirmFolder) return null;
      if (!rows.some((row) => row.projectKey === added.projectKey)) rows.push(added);
      return { name: added.name, host: added.host, orchestrator: added.orchestrator };
    });
    await page.exposeFunction("fixtureCall", (name, args) =>
      name === "portfolio" ? rows : fixtureBridge[name](...args));
    await page.addInitScript((methods) => {
      window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
      window.rexEffort.onChange = () => () => {};
      window.desktopBridge = { platform: "darwin", addProject: () => window.fixtureAddProject(), setBadgeCount: async () => {} };
    }, Object.keys(fixtureBridge));
    await page.goto(origin + "/index.html");

    const trigger = page.getByRole("combobox", { name: "Project", exact: true });
    const popup = page.getByRole("listbox");
    const archived = popup.getByRole("option", { name: "Archived", exact: true });
    const sessions = popup.getByRole("option", { name: "Other sessions", exact: true });
    const add = popup.getByRole("option", { name: "Add project…", exact: true });
    const checkPlacement = async (selection) => {
      await popup.waitFor();
      await popup.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
      const [anchor, menu] = await Promise.all([trigger.boundingBox(), popup.boundingBox()]);
      console.log(JSON.stringify({ viewport, crowded, selection, anchor, menu }));
      if (process.env.PICKER_EVIDENCE_DIR && !crowded) {
        await page.screenshot({
          path: resolve(process.env.PICKER_EVIDENCE_DIR, `${viewport.width}-${selection}.png`),
          clip: { x: 0, y: 0, width: empty ? 272 : 614, height: 314 },
        });
      }
      try {
        assert.ok(menu.y >= anchor.y + anchor.height, "popup must start below its trigger");
        assert.ok(menu.x >= 0 && menu.x + menu.width <= viewport.width, "popup must fit the window width");
        assert.ok(menu.y + menu.height <= viewport.height, "popup must fit the window height");
      } catch (error) {
        failures.push(`${viewport.width}x${viewport.height}, ${crowded ? "crowded, " : ""}${selection}: ${error.message}`);
      }
    };

    if (empty) {
      await page.getByText("No efforts yet", { exact: true }).waitFor();
      await page.getByText("No projects yet. Choose Add project… from the sidebar project dropdown.").waitFor();
      await trigger.focus();
      await page.keyboard.press("Enter");
      await checkPlacement("empty");
      assert.deepEqual(await popup.getByRole("option").allTextContents(), ["Add project…"]);
      await page.keyboard.press("ArrowDown");
      assert.equal(addCalls, 0);
      confirmFolder = true;
      await page.keyboard.press("Enter");
      await page.waitForURL(/#\/local\/payments-lead\/block/);
      await trigger.getByText("Payments", { exact: true }).waitFor();
      assert.equal(addCalls, 1);
      await page.reload();
      await trigger.getByText("Payments", { exact: true }).waitFor();
      await trigger.click();
      await checkPlacement("added");
      const payments = popup.getByRole("option", { name: "Payments", exact: true });
      assert.equal(await payments.getAttribute("aria-selected"), "true");
      await add.click();
      await popup.waitFor({ state: "hidden" });
      await trigger.click();
      await payments.waitFor();
      assert.equal(await payments.count(), 1);
      assert.equal(addCalls, 2);
      await page.keyboard.press("Escape");
      await page.locator('[data-slot="sidebar"]').getByRole("button", { name: "New effort", exact: true }).click();
      await page.getByRole("form", { name: "New effort", exact: true }).waitFor();
      await context.close();
      continue;
    }

    await trigger.click();
    await sessions.click();
    assert.equal(await trigger.innerText(), "Other sessions");
    await page.getByRole("button", { name: "silent-oasis", exact: true }).waitFor();
    await trigger.click();
    await checkPlacement("sessions");
    await add.click();
    await popup.waitFor({ state: "hidden" });
    assert.equal(await trigger.innerText(), "Other sessions");
    assert.equal(addCalls, 1);
    assert.equal(await trigger.evaluate((element) => element === document.activeElement), true);
    await trigger.click();
    await archived.click();
    assert.equal(await trigger.innerText(), "Archived");
    await page.getByRole("button", { name: /Archived/ }).click();
    await page.getByRole("button", { name: "past-effort", exact: true }).waitFor();

    await trigger.focus();
    await page.keyboard.press("Enter");
    await checkPlacement("archived");
    assert.equal(await archived.getAttribute("aria-selected"), "true");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await popup.waitFor({ state: "hidden" });
    assert.equal(await trigger.innerText(), "Other sessions");
    assert.equal(await trigger.evaluate((element) => element === document.activeElement), true);
    await context.close();
  }
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
