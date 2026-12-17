// The Electron renderer's half of the operator proof: the same shared renderer, served from a
// fresh stage by a private gateway on a spare port and driven in headless Chromium, so no window
// takes focus and the clipboard is never touched. Source the stage's env.sh and pass the port.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readdirSync, renameSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const { OPERATOR_STAGE: stage, OPERATOR_EFFORT: effort, OPERATOR_SESSION: session, OPERATOR_BLOCK: block } = process.env;
assert.match(stage ?? "", /^\/tmp\/eft361\.[^/]+$/);
const port = Number(process.argv[2]);
assert.ok(port > 1024 && port !== 5199, "a spare port, never the dev gateway's");
const root = fileURLToPath(new URL("../../../", import.meta.url));
const out = join(stage, "evidence");
mkdirSync(out, { recursive: true });
const started = performance.now();
const log = (event, fields = {}) =>
  console.log(JSON.stringify({ t: +((performance.now() - started) / 1000).toFixed(2), event, ...fields }));
const capture = () => execFileSync("rex", ["--autostart=false", "block", "capture", "-s", session, "-b", block, "--trim"], { encoding: "utf8", timeout: 3000 });

const gateway = spawn(join(root, "bin/rex-effort"), ["serve", "--http"], {
  env: { ...process.env, REX_EFFORT_HTTP_PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
});
const require = createRequire(join(root, "apps/desktop/package.json"));
const { chromium } = require("playwright-core");
let browser;
try {
  for (let i = 0; ; i++) {
    try { await fetch(`http://127.0.0.1:${port}/`); break; }
    catch { if (i > 80) throw Error("gateway did not start"); await delay(150); }
  }
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2,
    colorScheme: "dark", recordVideo: { dir: out, size: { width: 1280, height: 800 } } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/local/${encodeURIComponent(effort)}/${encodeURIComponent(block)}`);
  const snap = async name => {
    await page.screenshot({ path: join(out, `electron-${name}.png`) });
    writeFileSync(join(out, `electron-${name}-aria.yml`), await page.locator("body").ariaSnapshot());
  };
  const worker = page.getByText("Worker A").first();
  await worker.waitFor({ timeout: 20000 });
  log("running");
  await snap("1-running");
  const composer = page.getByRole("textbox").last();
  await composer.waitFor();

  await page.getByText(/Needs you/i).first().waitFor({ timeout: 30000 });
  log("question");
  const inbox = page.getByRole("tab", { name: /Inbox/ }).or(page.getByRole("button", { name: /^Inbox/ })).first();
  if (await inbox.count()) await inbox.click();
  await snap("2-question");

  const answer = "Base it on main.";
  await composer.click();
  await composer.fill(answer);
  await composer.press("Enter");
  await page.getByText(answer).first().waitFor();
  for (let i = 0; i < 60 && !capture().includes(`ANSWER 1: ${answer}`); i++) await delay(250);
  assert.ok(capture().includes(`ANSWER 1: ${answer}`));
  log("sent", { draft: await composer.inputValue() });
  await snap("3-sent");
  await page.getByText(/Applied answer 1/).first().waitFor({ timeout: 20000 });
  log("answered");
  await snap("4-answered");

  await page.getByText(/Needs you/i).first().waitFor({ timeout: 40000 });
  const second = "Then open the PR.";
  await composer.click();
  await composer.fill(second);
  await composer.press("Enter");
  for (let i = 0; i < 80 && !capture().includes(`ANSWER 2: ${second}`); i++) await delay(250);
  assert.ok(capture().includes(`ANSWER 2: ${second}`));
  await page.getByText(/Applied answer 2/).first().waitFor({ timeout: 20000 });
  log("delivered");
  await snap("6-delivered");
  await context.close();
  const video = readdirSync(out).find(f => f.endsWith(".webm"));
  if (video) renameSync(join(out, video), join(out, "electron.webm"));
} finally {
  await browser?.close();
  gateway.kill("SIGTERM");
}
