// Navigation pass (EFT-322), in the production renderer with fixture data: not-found pages name what the link names,
// the sidebar search works from the keyboard, and no control on the main pages is a target under 24 px.
// Run after `pnpm --dir apps/desktop build`:
//   CHROMIUM_PATH=/path/to/chromium node apps/desktop/scripts/navigation.test.mjs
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
const origin = "https://navigation-fixture.invalid";
const [demo] = await fixtureBridge.portfolio();
const chat = `/local/Demo/${encodeURIComponent(demo.orchestrator)}`;

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
const failures = [];
const expect = (ok, message) => { if (!ok) failures.push(message); };
try {
  const open = async (path, viewport = { width: 1440, height: 900 }) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: proof ? 2 : 1, colorScheme: "dark", reducedMotion: "reduce", serviceWorkers: "block" });
    // Served as the HTTP bridge serves it (incidents.test.mjs): index.html, with a root base, for every route.
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url()), file = resolve(out, "." + url.pathname);
      if (url.origin !== origin) return route.fulfill({ status: 404, body: "" });
      if (file.startsWith(out + "/") && existsSync(file) && statSync(file).isFile() && extname(file) !== ".html") return route.fulfill({ path: file });
      if (!extname(url.pathname) || extname(url.pathname) === ".html")
        return route.fulfill({ contentType: "text/html", body: readFileSync(resolve(out, "index.html"), "utf8").replace("<head>", '<head><base href="/" />') });
      return route.fulfill({ status: 404, body: "" });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    // As the engine answers: a board for a name this host has no effort or session by fails.
    await page.exposeFunction("fixtureCall", (name, args) => {
      if (name === "board" && args[0] !== "Demo") throw Error(`no Rex session named ${args[0]}`);
      return fixtureBridge[name](...args);
    });
    await page.addInitScript((methods) => {
      window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
      window.rexEffort.onChange = () => () => {};
    }, Object.keys(fixtureBridge));
    await page.goto(origin + path);
    await page.waitForTimeout(1500);
    return { page, close: () => context.close() };
  };
  const shot = async (page, name) => {
    if (!proof) return;
    await page.waitForTimeout(400);
    await page.screenshot({ path: resolve(proof, `${name}.png`) });
  };

  // Not-found copy names the parts of the link as what they are.
  {
    const { page, close } = await open("/local/NoSuchEffort");
    const text = await page.locator("main, [data-slot=sidebar-inset]").first().innerText();
    await shot(page, "322-unknown-effort");
    expect(/No effort named “NoSuchEffort”/.test(text) && !/No session named/.test(text), `322: a missing effort is not named as an effort: ${JSON.stringify(text.slice(0, 200))}`);
    await close();
  }
  {
    const { page, close } = await open("/nonexistent/path/zzz");
    const text = await page.locator("main, [data-slot=sidebar-inset]").first().innerText();
    await shot(page, "322-unknown-host");
    // HostLink's page (EFT-317): the host is what's unknown.
    expect(/No connection named nonexistent/.test(text), `322: /nonexistent/path/zzz does not say the host is unknown: ${JSON.stringify(text.slice(0, 200))}`);
    expect(!/session named path/i.test(text), "322: /nonexistent/path/zzz calls the effort a session");
    await close();
  }
  {
    const { page, close } = await open(`/projects/${encodeURIComponent(JSON.stringify(["local", "/nope"]))}`);
    const text = await page.locator("main, [data-slot=sidebar-inset]").first().innerText();
    await shot(page, "322-unknown-project");
    expect(/Project not found/.test(text) && /\/nope/.test(text), `322: an unknown project does not say so: ${JSON.stringify(text.slice(0, 200))}`);
    await close();
  }

  // The sidebar search: ArrowDown moves into the results and between them, ArrowUp back, Enter opens the first.
  {
    const { page, close } = await open("/local/Demo");
    const search = page.getByRole("searchbox", { name: "Search efforts and blocks" });
    await search.fill("orch");
    await page.waitForTimeout(400);
    await search.press("ArrowDown");
    const first = await page.evaluate(() => document.activeElement?.getAttribute("data-sidebar-row"));
    await shot(page, "322-search-arrow-down");
    expect(!!first, "322: ArrowDown in the search field did not move to a result");
    await page.keyboard.press("ArrowUp");
    expect(await search.evaluate((el) => el === document.activeElement), "322: ArrowUp from the first result did not return to the field");
    await search.press("Enter");
    await page.waitForTimeout(800);
    expect(decodeURIComponent(new URL(page.url()).pathname) === decodeURIComponent(chat),
      `322: Enter in the search field did not open the first result (at ${page.url()})`);
    await close();
  }

  // Every control on the main pages is at least 24 × 24 px (WCAG 2.5.8). Text links inside a sentence are exempt,
  // as WCAG exempts them; the sidebar's resize rail is a drag handle as tall as the window.
  for (const path of ["/local/Demo", chat, "/settings/agents?effort=Demo", "/settings/effort?effort=Demo", "/"]) {
    const { page, close } = await open(path);
    const small = await page.evaluate(() => [...document.querySelectorAll(
      "a[href],button,[role=button],[role=tab],[role=menuitem],[role=combobox],[role=checkbox],[role=switch]")].flatMap((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).display === "inline" || el.matches("[data-sidebar=rail]")) return [];
      return r.width >= 24 && r.height >= 24 ? [] : [`${(el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 50)} (${Math.round(r.width)}×${Math.round(r.height)})`];
    }));
    expect(small.length === 0, `322 targets on ${path}: ${small.join("; ")}`);
    await close();
  }

  if (check) assert.deepEqual(failures, []);
  else console.log(JSON.stringify({ failures }, null, 1));
} finally {
  await browser.close();
}
