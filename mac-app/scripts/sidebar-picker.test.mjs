import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../src/shared/fixtureBridge.ts";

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
  for (const { viewport, crowded } of [
    { viewport: { width: 800, height: 314 }, crowded: false },
    { viewport: { width: 1280, height: 800 }, crowded: false },
    { viewport: { width: 800, height: 314 }, crowded: true },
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
    const rows = crowded ? [...portfolio, ...manyProjects] : portfolio;
    await page.exposeFunction("fixtureCall", (name, args) =>
      name === "portfolio" ? rows : fixtureBridge[name](...args));
    await page.addInitScript((methods) => {
      window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
      window.rexEffort.onChange = () => () => {};
      window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
    }, Object.keys(fixtureBridge));
    await page.goto(origin + "/index.html");

    const trigger = page.getByRole("combobox", { name: "Project", exact: true });
    const popup = page.getByRole("listbox");
    const archived = popup.getByRole("option", { name: "Archived", exact: true });
    const sessions = popup.getByRole("option", { name: "Other sessions", exact: true });
    const checkPlacement = async (selection) => {
      await popup.waitFor();
      await popup.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
      const [anchor, menu] = await Promise.all([trigger.boundingBox(), popup.boundingBox()]);
      console.log(JSON.stringify({ viewport, crowded, selection, anchor, menu }));
      if (process.env.PICKER_EVIDENCE_DIR && !crowded) {
        await page.screenshot({
          path: resolve(process.env.PICKER_EVIDENCE_DIR, `${viewport.width}-${selection}.png`),
          clip: { x: 0, y: 0, width: 614, height: 314 },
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

    await trigger.click();
    await sessions.click();
    assert.equal(await trigger.innerText(), "Other sessions");
    await page.getByRole("button", { name: "silent-oasis", exact: true }).waitFor();
    await trigger.click();
    await checkPlacement("sessions");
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
