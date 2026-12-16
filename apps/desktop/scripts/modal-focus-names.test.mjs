// EFT-349 and EFT-350, in the production renderer with fixture data. A phone's sheets (the sidebar, the right panel)
// are modal: the page behind is inert, the popup says aria-modal, Tab never leaves it, and Escape returns focus to
// the toggle. On the effort dashboard, every name cut short with "…" carries its full text as a tooltip.
// Run after `pnpm --dir apps/desktop build`:
//   CHROMIUM_PATH=/path/to/chromium node apps/desktop/scripts/modal-focus-names.test.mjs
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
const origin = "https://modal-focus-names.invalid";

// A burst with a 60-character name, in its own checkout, as the tester's were.
const longName = "Investigate the flaky upkeep sweep when two bursts share a fork";
const demoHome = fixtures.board("Demo");
const worker = "block:00000000-0000-4000-8000-0000000000b1";
demoHome.blocks.push({ ...demoHome.blocks[0], id: worker, name: longName, role: "worker", prs: [], transcript: null,
  parent: demoHome.orchestrator, checkout: "/demo-worktrees/" + longName.replaceAll(" ", "-").toLowerCase() });
demoHome.checkouts.push({ ...demoHome.checkouts[0], path: "/demo-worktrees/" + longName.replaceAll(" ", "-").toLowerCase(),
  kind: "worktree", branch: "burst/" + longName.replaceAll(" ", "-").toLowerCase(), writer: longName, blocks: [worker] });
const chat = `/local/Demo/${encodeURIComponent(demoHome.orchestrator)}`;

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
const failures = [];
const expect = (ok, message) => { if (!ok) failures.push(message); };
try {
  const open = async (path, viewport) => {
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
    await page.exposeFunction("fixtureCall", (name, args) => fixtureBridge[name](...args));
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
  const focusState = (page) => page.evaluate(() => {
    const el = document.activeElement;
    const dialog = [...document.querySelectorAll("[role=dialog]")].find((d) => !d.hidden && d.getBoundingClientRect().width > 0);
    return {
      inside: !!dialog && !!el && dialog.contains(el),
      guard: [...(el?.attributes ?? [])].some((a) => a.name.endsWith("focus-guard")),
      tag: el?.tagName,
      what: `${el?.tagName} ${(el?.getAttribute("aria-label") || el?.textContent || "").trim().slice(0, 30)}`,
      modal: dialog?.getAttribute("aria-modal") ?? null,
      rootInert: document.getElementById("root")?.inert ?? null,
    };
  });

  // EFT-349: each phone sheet keeps focus, and the page behind is inert while it is open.
  for (const { name, path, toggle } of [
    { name: "sidebar", path: "/", toggle: "[data-sidebar=trigger]" },
    { name: "right-panel", path: chat, toggle: 'button[aria-label="Toggle right panel"]' },
  ]) {
    const { page, close } = await open(path, { width: 375, height: 800 });
    const opener = page.locator(toggle).first();
    await opener.click();
    await page.waitForTimeout(600);
    const opened = await focusState(page);
    expect(opened.modal === "true", `349 ${name}: the open sheet has no aria-modal (${opened.modal})`);
    expect(opened.rootInert === true, `349 ${name}: the page behind the open sheet is not inert`);
    const escaped = [];
    // Tab and Shift+Tab, at a person's pace and at a script's, through more stops than the sheet has.
    for (const [key, pause] of [["Tab", 120], ["Shift+Tab", 120], ["Tab", 0]]) {
      for (let i = 0; i < 14; i++) {
        await page.keyboard.press(key);
        if (pause) await page.waitForTimeout(pause);
        const state = await focusState(page);
        // A focus guard (Base UI's) hands focus back on the next frame; anything else outside is an escape. One read,
        // so a guard is not judged by the element focus moves to after it.
        if (!state.inside && !state.guard && state.tag !== "BODY") escaped.push(`${key}: ${state.what}`);
      }
    }
    // The page behind takes no focus at all, by any route (a click through, focus coming back from the browser's
    // own controls): a control there refuses it.
    const behind = await page.evaluate(() => {
      const control = document.querySelector("#root button, #root a[href], #root input");
      control?.focus();
      return control && document.activeElement === control ? (control.getAttribute("aria-label") || control.textContent || "").trim().slice(0, 30) : null;
    });
    if (behind) escaped.push(`the page behind took focus: ${behind}`);
    if (proof) {
      // What the run found, over the page, so the screenshot shows it.
      const caption = [`aria-modal: ${opened.modal}`, `page behind inert: ${opened.rootInert}`,
        `focus outside the sheet: ${escaped.length ? [...new Set(escaped)].slice(0, 4).join("; ") : "never"}`];
      await page.evaluate((lines) => {
        const note = Object.assign(document.createElement("pre"), { textContent: lines.join("\n") });
        note.style.cssText = "position:fixed;left:8px;right:8px;bottom:8px;z-index:99999;margin:0;padding:8px;font:12px/1.4 ui-monospace,monospace;white-space:pre-wrap;background:#000c;color:#ff0;border-radius:6px";
        document.body.append(note);
      }, caption);
    }
    await shot(page, `349-${name}-sheet`);
    await page.evaluate(() => document.querySelector("body > pre")?.remove());
    expect(escaped.length === 0, `349 ${name}: focus reached the page behind the sheet: ${[...new Set(escaped)].join("; ")}`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(700);
    const after = await page.evaluate((selector) => ({
      onToggle: document.activeElement === document.querySelector(selector),
      what: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName,
      rootInert: document.getElementById("root")?.inert ?? null,
    }), toggle);
    expect(after.onToggle && after.rootInert === false, `349 ${name}: after Escape focus is on ${after.what} and the page is ${after.rootInert ? "still inert" : "live"}`);
    await close();
  }

  // EFT-350: on the dashboard, every name cut short shows its full text as a tooltip.
  for (const width of [375, 1440]) {
    const { page, close } = await open("/local/Demo", { width, height: 900 });
    const report = await page.evaluate((name) => {
      const main = document.querySelector("main");
      const cut = [...main.querySelectorAll(".truncate")].filter((el) => el.getBoundingClientRect().width > 0 && el.scrollWidth > el.clientWidth + 1);
      // The tooltip is on the cut element or a control around it, and holds the text that is cut.
      const missing = cut.filter((el) => {
        const holder = el.closest("[title]");
        return !holder || !main.contains(holder) || !holder.getAttribute("title").includes(el.textContent.trim().slice(0, 20));
      }).map((el) => el.textContent.trim().slice(0, 40));
      return { cut: cut.length, missing, shown: main.textContent.includes(name) };
    }, longName);
    await shot(page, `350-dashboard-${width}`);
    expect(report.shown, `350: the long burst name is not on the dashboard at ${width} px`);
    expect(report.cut > 0, `350: nothing is cut short at ${width} px, so the check proves nothing`);
    expect(report.missing.length === 0, `350: names cut short with no full-text tooltip at ${width} px: ${report.missing.join("; ")}`);
    await close();
  }

  if (check) assert.deepEqual(failures, []);
  else console.log(JSON.stringify({ failures }, null, 1));
} finally {
  await browser.close();
}
