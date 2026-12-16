import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

// EFT-274: the engine lists a new effort while its start is still running, so the portfolio holds it before
// api.newEffort returns. The form must not call its own effort's name taken; another effort's name still is.
// Run against the packaged renderer with CHROMIUM_PATH pointing to an installed Chromium; NEW_EFFORT_EVIDENCE_DIR
// saves screenshots of the form while starting and after a failed start.
const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const evidence = process.env.NEW_EFFORT_EVIDENCE_DIR;
const [summary] = await fixtureBridge.portfolio();
const origin = "https://new-effort-fixture.invalid";
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "dark", reducedMotion: "reduce", serviceWorkers: "block" });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const path = resolve(out, "." + url.pathname);
    if (url.origin !== origin || !path.startsWith(out + "/") || !existsSync(path)) return route.fulfill({ status: 404, body: "" });
    await route.fulfill({ path });
  });
  const page = await context.newPage();
  const rows = [{ ...summary }];
  // The engine's half of a start: the new effort is listed, then the start goes on until the test settles it.
  await page.exposeFunction("fixtureListEffort", (name) => {
    rows.unshift({ ...summary, name, session: name, orchestrator: null, archived: null });
    loadsSinceListed = 0;
  });
  // Portfolio loads since the last start listed its effort: the form has the list holding it once one lands.
  let loadsSinceListed = 0;
  await page.exposeFunction("fixtureCall", (name, args) => {
    if (name !== "portfolio") return fixtureBridge[name](...args);
    loadsSinceListed++;
    return rows;
  });
  await page.addInitScript((methods) => {
    const listeners = new Set();
    window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
    window.rexEffort.onChange = (cb) => (listeners.add(cb), () => listeners.delete(cb));
    window.rexEffort.newEffort = async (req) => {
      await window.fixtureListEffort(req.name);
      for (const cb of listeners) cb({ portfolio: true });
      const outcome = await new Promise((settle) => (window.settleStart = settle));
      if (outcome !== "ok") throw new Error(`a Rex session named ${req.name} exists`);
      return { name: req.name, session: req.name, path: `/fixture/efforts/${req.name}.json` };
    };
    window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
  }, Object.keys(fixtureBridge));
  await page.goto(origin + "/index.html");
  await page.locator('[data-slot="sidebar"]').getByRole("button", { name: "New effort", exact: true }).click();
  const form = page.getByRole("form", { name: "New effort", exact: true });
  await form.waitFor();
  const name = form.getByLabel("Name", { exact: true });
  const hint = form.locator("#new-effort-name-hint");
  const start = form.getByRole("button", { name: /Start effort|Starting…/ });
  await form.getByLabel("Working directory").fill("/fixture/effort");

  // Another effort's name is taken before Start.
  await name.fill(summary.name);
  await hint.getByText(`${summary.name} is taken.`).waitFor();
  await name.fill("qa-live-check");
  assert.equal(await name.getAttribute("aria-invalid"), null);

  const startOnce = async () => {
    await start.click();
    await form.getByRole("button", { name: "Starting…" }).waitFor();
    // The portfolio has reloaded with the effort being started in it, and the form has rendered it.
    while (loadsSinceListed === 0) await page.waitForTimeout(50);
    await page.waitForTimeout(300);
  };

  await startOnce();
  if (evidence) await page.screenshot({ path: resolve(evidence, "starting.png") });
  assert.doesNotMatch(await hint.innerText(), /taken/, "the effort being started was called taken");
  assert.equal(await name.getAttribute("aria-invalid"), null);

  // A failed start: the name is no longer this form's own, and the effort holding it is another one.
  await page.evaluate(() => window.settleStart("failed"));
  await form.getByRole("button", { name: "Start effort" }).waitFor();
  await hint.getByText("qa-live-check is taken.").waitFor();
  if (evidence) await page.screenshot({ path: resolve(evidence, "failed.png") });

  // A start that succeeds shows no error up to the dashboard.
  rows.shift();
  await page.reload();
  await page.locator('[data-slot="sidebar"]').getByRole("button", { name: "New effort", exact: true }).click();
  await form.getByLabel("Working directory").fill("/fixture/effort");
  await name.fill("qa-live-check");
  await startOnce();
  assert.doesNotMatch(await hint.innerText(), /taken/);
  await page.evaluate(() => window.settleStart("ok"));
  await page.waitForURL(/#\/local\/qa-live-check/);
  await context.close();
} finally {
  await browser.close();
}
