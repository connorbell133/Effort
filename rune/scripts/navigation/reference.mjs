// The renderer's half of the paired navigation proof (EFT-365): the shared renderer Electron loads,
// served from the stage by a private gateway on a spare port (never 5199) and driven in headless
// Chromium, so no window takes focus and the clipboard is never touched. Not the Electron shell:
// its Go back / Go forward buttons and ⌘[ are Electron-only, so Back here is the browser's.
// Source the stage's env.sh (after `pnpm --dir apps/desktop build`), then:
//
//   node scripts/navigation/reference.mjs PORT
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const { NAVIGATION_STAGE: stage, NAVIGATION_EFFORT: effort, NAVIGATION_BLOCKS: blockList } = process.env;
assert.match(stage ?? "", /^\/tmp\/eft365\.[^/]+$/);
const port = Number(process.argv[2]);
assert.ok(port > 1024 && port !== 5199, "a spare port, never the dev gateway's");
const blocks = blockList.split(" ");
const root = fileURLToPath(new URL("../../../", import.meta.url));
const out = join(stage, "raw", "electron");
mkdirSync(out, { recursive: true });
const started = performance.now();
const log = (event, fields = {}) => {
  const line = JSON.stringify({ t: +((performance.now() - started) / 1000).toFixed(2), event, ...fields });
  console.log(line);
  writeFileSync(join(out, "electron.jsonl"), line + "\n", { flag: "a" });
};
const link = host => `http://127.0.0.1:${port}/${host}/${encodeURIComponent(effort)}/${encodeURIComponent(blocks[0])}`;

const require = createRequire(join(root, "apps/desktop/package.json"));
// The built desktop as a windowless bridge (no window, no Dock, its own profile) on the stage's
// owner: its handlers read a block's screen through the owner (`screenTail`), as Electron does.
const desktopEnv = { ...process.env, REX_EFFORT_WINDOWLESS_BRIDGE: "1", REX_EFFORT_HTTP_PORT: String(port),
  REX_EFFORT_USER_DATA: join(stage, "electron-profile") };
delete desktopEnv.ELECTRON_RUN_AS_NODE;
const gateway = spawn(require("electron"), [join(root, "apps/desktop")], {
  env: desktopEnv, stdio: ["ignore", "pipe", "pipe"], detached: true, // its own group, so everything it starts stops with it
});
gateway.stdout.pipe(createWriteStream(join(out, "desktop.log")));
gateway.stderr.pipe(createWriteStream(join(out, "desktop.log"), { flags: "a" }));
const { chromium } = require("playwright-core");
let browser;
try {
  for (let i = 0; ; i++) {
    try { await fetch(`http://127.0.0.1:${port}/`); break; }
    catch { if (i > 80) throw Error("gateway did not start"); await delay(150); }
  }
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2,
    colorScheme: "dark", recordVideo: { dir: out, size: { width: 1600, height: 1000 } } });
  const page = await context.newPage();
  const row = id => page.locator(`[data-sidebar-row="${id}"]`).first();
  const active = () => page.evaluate(() => document.activeElement?.getAttribute("data-sidebar-row")
    ?? document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim().slice(0, 40));
  // SidebarContent wraps its rows in ScrollArea's viewport: that element scrolls, not the content.
  const scrolled = () => page.evaluate(id =>
    document.querySelector(`[data-sidebar-row="${id}"]`)?.closest("[data-slot=scroll-area-viewport]")?.scrollTop ?? null,
  blocks[0]);
  const still = async label => {
    await page.screenshot({ path: join(out, `electron-${label}.png`) });
    writeFileSync(join(out, `electron-${label}-aria.yml`), await page.locator("body").ariaSnapshot());
  };
  // Every visible control has a role and a name, and no row id is used twice (the DOM has no keys).
  const audit = async label => {
    const r = await page.evaluate(() => {
      const els = [...document.querySelectorAll("button, a[href], input, textarea, select, [role=tab], [role=option], [role=button], [role=menuitem]")]
        .filter(e => e.getClientRects().length && !e.closest("[aria-hidden=true], [inert]"));
      const name = e => (e.getAttribute("aria-label") || e.getAttribute("aria-labelledby") && document.getElementById(e.getAttribute("aria-labelledby"))?.textContent
        || e.getAttribute("title") || e.textContent || e.getAttribute("placeholder") || "").trim();
      const rows = els.map(e => e.getAttribute("data-sidebar-row")).filter(Boolean);
      return { controls: els.length, unnamed: els.filter(e => !name(e)).map(e => e.outerHTML.slice(0, 120)),
        twice: [...new Set(rows.filter((r, i) => rows.indexOf(r) !== i))] };
    });
    log("audit", { label, ...r });
  };

  // 1. A link to a host there is no connection to, whose effort and block are This Mac's.
  await page.goto(link("nowhere"));
  await page.getByText("Host not found").first().waitFor({ timeout: 20000 });
  await delay(1500);
  assert.equal(await page.locator('[aria-current="page"][data-sidebar-row]').count(), 0, "nothing selected");
  log("refused", { heading: "Host not found", url: page.url().replace(/^http:\/\/[^/]+/, "") });
  await still("1-refused");
  await audit("refused");

  // 2. The same effort and block on the host the link names.
  await page.goto(link("local"));
  await row(blocks[0]).waitFor({ timeout: 30000 });
  await page.getByText("Worker A").first().waitFor();
  // The worker's own output, read through the owner: the pair is only compared once it shows.
  await page.getByText("Worker A is idle.").first().waitFor({ timeout: 20000 });
  await still("2-link");
  log("link", { url: page.url().replace(/^http:\/\/[^/]+/, ""), output: "Worker A is idle.",
    sessionTab: await page.getByRole("tab", { name: /^Session/ }).count() });
  await audit("link");

  // 3. Keyboard: from A's row down to H's, open it, then Back.
  await row(blocks[0]).focus();
  for (let i = 0; i < blocks.length + 2 && (await active()) !== blocks.at(-1); i++) await page.keyboard.press("ArrowDown");
  assert.equal(await active(), blocks.at(-1));
  const top = await scrolled();
  assert.ok(top > 0, `the list scrolled to the last row (${top})`);
  const box = await row(blocks.at(-1)).boundingBox();
  await page.keyboard.press("Enter");
  await page.waitForURL(u => u.pathname.endsWith(encodeURIComponent(blocks.at(-1))));
  await still("3-opened");
  await page.goBack();
  await page.waitForURL(u => u.pathname.endsWith(encodeURIComponent(blocks[0])));
  await delay(300);
  await still("4-back");
  const back = { focused: await active(), scroll: [top, await scrolled()], row: [box, await row(blocks.at(-1)).boundingBox()] };
  log("back", back);
  assert.equal(back.focused, blocks.at(-1), "focus stays on the row");
  assert.equal(back.scroll[1], top, "the list is scrolled where it was");
  await audit("back");
  await page.goForward();
  await page.waitForURL(u => u.pathname.endsWith(encodeURIComponent(blocks.at(-1))));
  await page.goBack();
  await page.waitForURL(u => u.pathname.endsWith(encodeURIComponent(blocks[0])));

  // 4. The panel's tabs from the keyboard.
  await page.getByRole("tab", { name: /^Inbox/ }).focus();
  await page.keyboard.press("ArrowRight");
  const moved = await active();
  const inboxStill = await page.getByRole("tab", { name: /^Inbox/ }).getAttribute("aria-selected");
  await page.keyboard.press("Enter");
  await page.keyboard.press("End");
  await page.keyboard.press("Space");
  await still("5-tabs");
  log("tabs", { afterRight: moved, inboxSelectedAfterRight: inboxStill,
    bursts: await page.getByRole("tab", { name: /^Bursts/ }).getAttribute("aria-selected") });
  await audit("tabs");

  // 5. The folder: its chevron, a button of its own in the renderer.
  const chevron = page.getByRole("button", { name: `Collapse ${effort}` });
  await chevron.focus();
  await page.keyboard.press("Space");
  await still("6-folded");
  log("folder", { folded: await page.getByRole("button", { name: `Expand ${effort}` }).getAttribute("aria-expanded") });
  await page.getByRole("button", { name: `Expand ${effort}` }).press("Space");

  // 6. About 200 %: Electron's zoom 1.2⁴ in a 1600-point window lays out 772 points wide.
  await page.setViewportSize({ width: 772, height: 482 });
  await delay(400);
  const title = await page.evaluate(() => {
    const t = [...document.querySelectorAll("main *")].find(e => e.children.length === 0 && e.textContent.trim() === "Worker A");
    const r = t?.getBoundingClientRect();
    return r && [r.x, r.y, r.width, r.height];
  });
  const composer = page.getByRole("textbox").last();
  await composer.click();
  await composer.pressSequentially("still usable");
  assert.equal(await composer.inputValue(), "still usable");
  assert.ok(await page.getByText("Worker A is idle.").first().isVisible(), "the output at 200 %");
  await still("7-zoomed");
  log("zoom", { title, composer: await composer.boundingBox(), drawer: await page.locator("[data-mobile=true]").count() });
  await audit("zoomed");
  await composer.fill("");
  await context.close();
  const video = readdirSync(out).find(f => f.endsWith(".webm"));
  if (video) renameSync(join(out, video), join(out, "electron.webm"));
  log("done", { out });
} finally {
  await browser?.close();
  try { process.kill(-gateway.pid, "SIGTERM"); } catch { /* already gone */ }
}
