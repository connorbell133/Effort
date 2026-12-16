// Navigation pass 2 (EFT-339 to EFT-342), in the production renderer with fixture data: long names wrap on the
// not-found page, 200 % text keeps the block's name and the panel's tabs, Back restores a page's scroll, focus and
// page titles follow route changes, the project dashboard's profile controls are 24 px, and the right panel's open
// state follows other tabs.
// Run after `pnpm --dir apps/desktop build`:
//   CHROMIUM_PATH=/path/to/chromium node apps/desktop/scripts/navigation-followups.test.mjs
// RENDERER_DIR points at another build (a main checkout, for before shots); PROOF_DIR saves screenshots; CHECK=0 only
// captures (a before build fails the checks by design).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";
import * as fixtures from "../../../engine/node/src/shared/fixtures.ts";

const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const proof = process.env.PROOF_DIR ? resolve(process.env.PROOF_DIR) : null;
if (proof) mkdirSync(proof, { recursive: true });
const check = process.env.CHECK !== "0";
const origin = "https://navigation-followups.invalid";

// A worker block beside the orchestrator, named as the tester's was.
const demoHome = fixtures.board("Demo");
const worker = "block:00000000-0000-4000-8000-0000000000a1";
demoHome.blocks.push({ ...demoHome.blocks[0], id: worker, name: "Window 5c46cf03", role: "worker", prs: [], transcript: null });
const [demo] = await fixtureBridge.portfolio();
const projectKey = JSON.stringify(["local", "/demo"]);
// The Demo effort as a project's Team Lead, for the project dashboard and the Team Lead's title.
const leadPortfolio = [{ ...demo, isProjectLead: true, projectKey, projectName: "Effort App" }];
const projectConfig = { key: projectKey, host: "local", root: "/demo", name: "Effort App", folders: [], burst: {}, linear_projects: [], conflicts: [] };

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
const failures = [];
const expect = (ok, message) => { if (!ok) failures.push(message); };
try {
  const newContext = async ({ viewport = { width: 1440, height: 900 }, rootFontSize, overrides = {} } = {}) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: proof ? 2 : 1, colorScheme: "dark", reducedMotion: "reduce", serviceWorkers: "block" });
    // Served as the HTTP bridge serves it (incidents.test.mjs): index.html, with a root base, for every route.
    const head = '<head><base href="/" />' + (rootFontSize ? `<style>html{font-size:${rootFontSize}px!important}</style>` : "");
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url()), file = resolve(out, "." + url.pathname);
      if (url.origin !== origin) return route.fulfill({ status: 404, body: "" });
      if (file.startsWith(out + "/") && existsSync(file) && statSync(file).isFile() && extname(file) !== ".html") return route.fulfill({ path: file });
      if (!extname(url.pathname) || extname(url.pathname) === ".html")
        return route.fulfill({ contentType: "text/html", body: readFileSync(resolve(out, "index.html"), "utf8").replace("<head>", head) });
      return route.fulfill({ status: 404, body: "" });
    });
    await context.exposeFunction("fixtureCall", (name, args) => {
      if (overrides[name]) return overrides[name](...args);
      if (name === "board" && args[0] !== "Demo") throw Error(`no Rex session named ${args[0]}`);
      return fixtureBridge[name](...args);
    });
    const methods = [...new Set([...Object.keys(fixtureBridge), ...Object.keys(overrides)])];
    await context.addInitScript((names) => {
      window.rexEffort = Object.fromEntries(names.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
      window.rexEffort.onChange = () => () => {};
    }, methods);
    const page = async (path) => {
      const tab = await context.newPage();
      tab.setDefaultTimeout(10_000);
      await tab.goto(origin + path);
      await tab.waitForTimeout(1500);
      return tab;
    };
    return { context, page, close: () => context.close() };
  };
  const open = async (path, options) => {
    const ctx = await newContext(options);
    return { page: await ctx.page(path), close: ctx.close };
  };
  const shot = async (page, name) => {
    if (!proof) return;
    await page.waitForTimeout(400);
    await page.screenshot({ path: resolve(proof, `${name}.png`) });
  };

  // EFT-339: a 300-letter name wraps inside the not-found page, at a phone's width and a desktop's.
  for (const width of [375, 1440]) {
    const { page, close } = await open(`/local/${"x".repeat(300)}`, { viewport: { width, height: 800 } });
    const overflow = await page.evaluate(() => {
      const status = document.querySelector("main [role=status]");
      const parts = status ? [...status.querySelectorAll("[data-slot=empty-title], [data-slot=empty-description]")] : [];
      const box = (el) => el.getBoundingClientRect();
      return {
        found: parts.length,
        page: document.documentElement.scrollWidth - innerWidth,
        outside: parts.filter((el) => box(el).left < -1 || box(el).right > innerWidth + 1).length,
        clipped: parts.filter((el) => el.scrollWidth > el.clientWidth + 1).length,
      };
    });
    await shot(page, `339-long-name-${width}`);
    expect(overflow.found === 2 && overflow.page <= 0 && overflow.outside === 0 && overflow.clipped === 0,
      `339: a 300-letter effort name overflows the not-found page at ${width} px: ${JSON.stringify(overflow)}`);
    await close();
  }

  // EFT-340: at 200 % text, the header keeps the block's name, and every right-panel tab is inside the panel.
  {
    const { page, close } = await open(`/local/Demo/${encodeURIComponent(worker)}`, { rootFontSize: 32 });
    const header = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Block breadcrumb"]');
      const current = nav?.querySelector("[aria-current=page]");
      const text = current?.querySelector("[data-slot=workspace-breadcrumb-text]");
      const n = nav?.getBoundingClientRect(), c = text?.getBoundingClientRect();
      return n && c ? { width: Math.round(c.width), inside: c.left >= n.left - 1 && c.right <= n.right + 1, rem: parseFloat(getComputedStyle(document.documentElement).fontSize) } : null;
    });
    await shot(page, "340-text-200-header");
    expect(header && header.rem === 32 && header.width >= 4 * 32 && header.inside,
      `340: at 200 % text the current block's name is squeezed out of the breadcrumb: ${JSON.stringify(header)}`);
    // Open the panel, docked or as a sheet, whichever the room allows at this size.
    const toggle = page.getByRole("button", { name: /right panel|panel/i }).first();
    if (!(await page.locator("[data-right-panel-tabbar]").isVisible().catch(() => false))) await toggle.click();
    await page.waitForTimeout(600);
    const tabs = await page.evaluate(() => {
      const bar = [...document.querySelectorAll("[data-right-panel-tabbar]")].find((el) => el.getBoundingClientRect().width > 0);
      if (!bar) return null;
      const b = bar.getBoundingClientRect();
      return [...bar.querySelectorAll("[role=tab]")].map((tab) => {
        const r = tab.getBoundingClientRect();
        return { tab: tab.textContent.trim(), inside: r.left >= b.left - 1 && r.right <= b.right + 1 && r.right <= innerWidth + 1 };
      });
    });
    await shot(page, "340-text-200-panel");
    expect(tabs && tabs.length >= 4 && tabs.every((t) => t.inside),
      `340: at 200 % text a right-panel tab is outside the panel: ${JSON.stringify(tabs)}`);
    await close();
  }
  // At the default text size the panel still docks beside the chat at 1440 px, as before.
  {
    const { page, close } = await open(`/local/Demo/${encodeURIComponent(worker)}`);
    const docked = await page.evaluate(() => {
      const bar = document.querySelector("[data-right-panel-tabbar]");
      return !!bar && !bar.closest("[role=dialog]") && bar.getBoundingClientRect().width > 0;
    });
    expect(docked, "340: at the default text size the panel no longer docks at 1440 px");
    await close();
  }

  // EFT-341: Back puts the effort dashboard's own scroller back where it was.
  {
    const ctx = await newContext({ viewport: { width: 1280, height: 420 } });
    const page = await ctx.page("/local/Demo");
    const scroller = page.locator("[data-settings-page-scroll]").first();
    const max = await scroller.evaluate((el) => el.scrollHeight - el.clientHeight);
    const target = Math.min(600, Math.floor(max * 0.8));
    await scroller.hover();
    await page.mouse.wheel(0, target);
    await page.waitForTimeout(500);
    const before = await scroller.evaluate((el) => el.scrollTop);
    // Open a block from the sidebar, as the tester opened a block from the dashboard.
    await page.locator("[data-sidebar-row]").filter({ hasText: "Orchestrator" }).first().click();
    await page.waitForTimeout(800);
    await page.goBack();
    await page.waitForTimeout(1200);
    const after = await page.locator("[data-settings-page-scroll]").first().evaluate((el) => el.scrollTop);
    await shot(page, "341-back-restores-scroll");
    expect(before > 100 && Math.abs(after - before) <= 2, `341: Back did not restore the page's scroll: ${before} before, ${after} after (max ${max})`);
    await ctx.close();
  }

  // EFT-341: opening a project from Home by keyboard leaves focus on the new page, not on <body>.
  {
    const { page, close } = await open("/");
    const row = page.locator("main a[href]").filter({ hasText: "Demo" }).first();
    await row.focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1200);
    const focus = await page.evaluate(() => {
      const el = document.activeElement;
      return { tag: el?.tagName, text: (el?.textContent ?? "").trim().slice(0, 40), inPage: !!el?.closest("main[data-slot=sidebar-inset]") };
    });
    await shot(page, "341-focus-after-open");
    expect(focus.tag !== "BODY" && focus.inPage, `341: after opening a project from Home, focus is on ${JSON.stringify(focus)}`);
    await close();
  }

  // EFT-341: every page names itself in the tab, and the Team Lead is "Team Lead" there as on the page.
  for (const [path, title, options] of [
    ["/", "Projects · Effort"],
    ["/new", "New effort · Effort"],
    ["/settings/agents?effort=Demo", "Agents · Settings · Effort"],
    ["/settings/appearance", "Appearance · Settings · Effort"],
    [`/local/Demo/${encodeURIComponent(demo.orchestrator)}`, "Team Lead · Effort App · Effort", { overrides: { portfolio: () => leadPortfolio } }],
  ]) {
    const { page, close } = await open(path, options);
    const actual = await page.title();
    expect(actual === title, `341: ${path} is titled ${JSON.stringify(actual)}, not ${JSON.stringify(title)}`);
    await close();
  }

  // EFT-342: the project dashboard's profile rows and Default profile control are at least 24 px tall.
  {
    const { page, close } = await open(`/projects/${encodeURIComponent(projectKey)}`, {
      overrides: { portfolio: () => leadPortfolio, projectConfig: () => projectConfig, projectConfigUpdate: () => projectConfig },
    });
    const small = await page.evaluate(() => [...document.querySelectorAll("main button, main a[href], main [role=combobox]")].flatMap((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).display === "inline") return [];
      return r.height >= 24 && r.width >= 24 ? [] : [`${(el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 50)} (${Math.round(r.width)}×${Math.round(r.height)})`];
    }));
    const profiles = await page.locator('main button[aria-label^="Edit "][aria-label$=" profile"]').count();
    await shot(page, "342-project-profiles");
    expect(profiles > 0, "342: the project dashboard shows no profile rows");
    expect(small.length === 0, `342: targets under 24 px on the project dashboard: ${small.join("; ")}`);
    await close();
  }

  // EFT-342: closing the docked panel in one tab closes it in the other tab of the same chat.
  {
    const ctx = await newContext();
    const path = `/local/Demo/${encodeURIComponent(worker)}`;
    const a = await ctx.page(path), b = await ctx.page(path);
    const docked = (tab) => tab.evaluate(() => !!document.querySelector("[data-right-panel-tabbar]"));
    const openBefore = (await docked(a)) && (await docked(b));
    await a.getByRole("button", { name: /hide.*panel|close.*panel|toggle.*panel|right panel/i }).first().click();
    await a.waitForTimeout(600);
    const closedA = !(await docked(a)), closedB = !(await docked(b));
    await shot(b, "342-panel-other-tab");
    expect(openBefore && closedA && closedB, `342: the panel did not follow the other tab: open before ${openBefore}, closed in A ${closedA}, closed in B ${closedB}`);
    await ctx.close();
  }

  // EFT-342: the build has a real /favicon.ico, so the gateway serves an icon there, not the app's page.
  {
    const ico = resolve(out, "favicon.ico");
    const bytes = existsSync(ico) ? readFileSync(ico) : null;
    expect(!!bytes && bytes.readUInt16LE(0) === 0 && bytes.readUInt16LE(2) === 1, "342: the build has no favicon.ico icon");
  }

  if (check) assert.deepEqual(failures, []);
  else console.log(JSON.stringify({ failures }, null, 1));
} finally {
  await browser.close();
}
