// The right panel beside a chat: which widths dock it, whether it is remembered, and its tabs from the keyboard
// (EFT-319, EFT-320, EFT-321), in the production renderer with fixture data. Run after `pnpm --dir apps/desktop build`:
//   CHROMIUM_PATH=/path/to/chromium node apps/desktop/scripts/right-panel.test.mjs
// RENDERER_DIR points at another build (a main checkout, for before shots); PROOF_DIR saves screenshots; CHECK=0 only
// captures (a before build fails the checks by design).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const proof = process.env.PROOF_DIR ? resolve(process.env.PROOF_DIR) : null;
if (proof) mkdirSync(proof, { recursive: true });
const check = process.env.CHECK !== "0";
const origin = "https://right-panel-fixture.invalid";
const [demo] = await fixtureBridge.portfolio();
const chat = `/local/Demo/${encodeURIComponent(demo.orchestrator)}`;
const CHAT_MIN = 440; // rightPanelLayout.ts CHAT_COLUMN_MIN_WIDTH

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
const failures = [];
const expect = (ok, message) => { if (!ok) failures.push(message); };
try {
  const open = async (viewport, path) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: proof ? 2 : 1, colorScheme: "dark", reducedMotion: "reduce", serviceWorkers: "block" });
    // Served as the HTTP bridge serves it (incidents.test.mjs): index.html, with a root base, for every route.
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url()), path = resolve(out, "." + url.pathname);
      if (url.origin !== origin) return route.fulfill({ status: 404, body: "" });
      if (path.startsWith(out + "/") && existsSync(path) && statSync(path).isFile() && extname(path) !== ".html") return route.fulfill({ path });
      if (!extname(url.pathname) || extname(url.pathname) === ".html")
        return route.fulfill({ contentType: "text/html", body: readFileSync(resolve(out, "index.html"), "utf8").replace("<head>", '<head><base href="/" />') });
      return route.fulfill({ status: 404, body: "" });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.exposeFunction("fixtureCall", (name, args) => fixtureBridge[name](...args));
    await page.addInitScript((methods) => {
      window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
      window.rexEffort.onChange = () => () => {};
    }, Object.keys(fixtureBridge));
    await page.goto(origin + path);
    await page.locator("[data-chat-column]").waitFor();
    await page.waitForTimeout(500);
    return { page, close: () => context.close() };
  };
  const shot = async (page, name) => {
    if (!proof) return;
    await page.waitForTimeout(400);
    await page.screenshot({ path: resolve(proof, `${name}.png`) });
  };
  // The docked panel (a region beside the chat) and the sheet (a dialog over it), as they show.
  const layout = (page) => page.evaluate(() => {
    const visible = (el) => !!el && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== "hidden";
    const column = document.querySelector("[data-chat-column]");
    const region = [...document.querySelectorAll('[role="region"]')].find((el) => el.getAttribute("aria-label")?.startsWith("Workspace panel"));
    const sheet = document.querySelector("[data-right-panel-tabbar]")?.closest('[role="dialog"]');
    return {
      chat: Math.round(column.getBoundingClientRect().width),
      docked: visible(region) && !region.closest('[role="dialog"]') ? Math.round(region.getBoundingClientRect().width) : 0,
      sheet: visible(sheet) && !sheet.hidden,
    };
  });

  // EFT-319: at 1024 with the sidebar open, the chat keeps a usable width: the panel docks only if it fits beside it.
  for (const width of [1024, 1100, 1280]) {
    const { page, close } = await open({ width, height: 800 }, chat);
    const m = await layout(page);
    console.log(JSON.stringify({ width, ...m }));
    await shot(page, `319-chat-${width}`);
    expect(m.chat >= CHAT_MIN, `319 at ${width}: the chat column is ${m.chat} px beside a ${m.docked} px panel`);
    expect(!m.sheet, `319 at ${width}: the panel opened as a sheet over the chat`);
    await close();
  }

  // EFT-320 A: the docked panel stays closed across a reload, as the sidebar does.
  {
    const { page, close } = await open({ width: 1440, height: 800 }, chat);
    expect((await layout(page)).docked > 0, "320 A: the docked panel is not open by default");
    await page.locator("[data-right-panel-toggle]").first().click();
    await page.waitForTimeout(400);
    expect((await layout(page)).docked === 0, "320 A: the toggle did not close the panel");
    await page.reload();
    await page.locator("[data-chat-column]").waitFor();
    await page.waitForTimeout(600);
    const m = await layout(page);
    await shot(page, "320-reload-closed-1440");
    expect(m.docked === 0 && !m.sheet, `320 A: the panel opened again after a reload (${JSON.stringify(m)})`);
    await close();
  }

  // EFT-320 B: narrowing from desktop to phone width leaves the chat showing, the sheet closed until asked for.
  {
    const { page, close } = await open({ width: 1440, height: 800 }, chat);
    expect((await layout(page)).docked > 0, "320 B: the docked panel is not open at 1440");
    await page.setViewportSize({ width: 375, height: 800 });
    await page.waitForTimeout(600);
    const m = await layout(page);
    await shot(page, "320-resized-to-375");
    expect(!m.sheet && m.docked === 0, `320 B: the panel covers the chat after narrowing (${JSON.stringify(m)})`);
    // The toggle still opens the sheet, and widening again shows the remembered docked panel.
    await page.locator("[data-right-panel-toggle]").first().click();
    await page.waitForTimeout(400);
    expect((await layout(page)).sheet, "320 B: the toggle did not open the sheet at 375");
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.waitForTimeout(600);
    const wide = await layout(page);
    expect(wide.docked > 0 && !wide.sheet, `320 B: widening again lost the docked panel (${JSON.stringify(wide)})`);
    await close();
  }

  // EFT-321: each tab is a real target with a ring of its own, and the arrows, Home and End move between them.
  {
    const { page, close } = await open({ width: 1440, height: 800 }, chat);
    const tabs = page.locator("[data-right-panel-tab-list] [role=tab]");
    const boxes = await tabs.evaluateAll((els) => els.map((el) => {
      const r = el.getBoundingClientRect();
      return { name: el.getAttribute("title") ?? el.textContent, w: Math.round(r.width), h: Math.round(r.height) };
    }));
    console.log(JSON.stringify({ tabs: boxes }));
    expect(boxes.length >= 4, `321: expected the four tabs, found ${boxes.length}`);
    for (const b of boxes) expect(b.w >= 20 && b.h >= 20, `321: the ${b.name} tab is ${b.w}×${b.h}`);
    // Playwright clicks the tab itself (it couldn't click a 0×0 Blocks).
    await tabs.filter({ hasText: "Blocks" }).click({ timeout: 3000 }).catch(() => failures.push("321: Blocks can't be clicked"));
    await page.waitForTimeout(200);
    expect(await tabs.filter({ hasText: "Blocks" }).getAttribute("aria-selected") === "true", "321: clicking Blocks did not open it");
    await tabs.first().focus();
    const focused = () => page.evaluate(() => {
      const el = document.activeElement;
      const r = el.getBoundingClientRect();
      return { role: el.getAttribute("role"), name: el.getAttribute("title"), ring: getComputedStyle(el).boxShadow, w: r.width };
    });
    const names = boxes.map((b) => b.name);
    await page.keyboard.press("ArrowRight");
    const second = await focused();
    await shot(page, "321-focus-after-arrow");
    expect(second.role === "tab" && second.name === names[1], `321: ArrowRight did not move to ${names[1]} (${JSON.stringify(second)})`);
    expect(second.ring !== "none" && second.w >= 20, `321: the focused tab shows no ring of its own (${JSON.stringify(second)})`);
    await page.keyboard.press("End");
    expect((await focused()).name === names.at(-1), "321: End did not move to the last tab");
    await page.keyboard.press("Home");
    expect((await focused()).name === names[0], "321: Home did not move to the first tab");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    expect(await tabs.nth(1).getAttribute("aria-selected") === "true", `321: Enter did not open ${names[1]}`);
    await close();
  }

  if (check) assert.deepEqual(failures, []);
  else console.log(JSON.stringify({ failures }, null, 1));
} finally {
  await browser.close();
}
