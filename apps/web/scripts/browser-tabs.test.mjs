// Several tabs of the browser client on one gateway (EFT-287, EFT-295): the built web app (apps/web/dist) served by the
// gateway's real serveBridge over HTTP/1.1, in real Chromium, which allows 6 connections per host for all its tabs.
// Run: pnpm --dir apps/web build && CHROMIUM_PATH=... node apps/web/scripts/browser-tabs.test.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { serveBridge } from "../../../packages/gateway/src/http.ts";
import { isBrowserMethod } from "../../../packages/gateway/src/browserRoutes.ts";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const dist = fileURLToPath(new URL("../dist/", import.meta.url));

async function until(ok, what, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await delay(25);
  }
}

async function gateway(t) {
  const handlers = Object.fromEntries(Object.entries(fixtureBridge).filter(([name, fn]) => typeof fn === "function" && isBrowserMethod(name)));
  const streams = new Set();
  const subscribe = (cb) => (streams.add(cb), () => streams.delete(cb));
  const server = serveBridge(handlers, subscribe, undefined, dist);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  return { url: `http://127.0.0.1:${server.address().port}`, streams, emit: (change) => streams.forEach((cb) => cb(change)) };
}

async function chromiumFor(t) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  return browser.newContext();
}

/** A tab on the Demo effort, once the app has mounted; `reads` counts the bridge reads it makes. */
async function openTab(context, url) {
  const page = await context.newPage();
  const tab = { page, reads: 0 };
  page.on("request", (request) => { if (/\/bridge\/(board|portfolio)$/.test(new URL(request.url()).pathname)) tab.reads++; });
  await page.goto(`${url}/local/Demo`);
  await page.waitForFunction(() => document.getElementById("root")?.childElementCount > 0 && !document.querySelector("[data-bridge-status]"));
  return tab;
}

test("six tabs share one event stream, and a request in the last tab answers at once (EFT-287)", async (t) => {
  const host = await gateway(t);
  const context = await chromiumFor(t);
  const tabs = [];
  for (let i = 0; i < 6; i++) tabs.push(await openTab(context, host.url));
  await until(() => host.streams.size >= 1, "the event stream");
  await delay(300);
  // On main every tab held its own stream: six tabs held all six of the browser's connections to the host.
  assert.equal(host.streams.size, 1);
  const ms = await tabs.at(-1).page.evaluate(async () => {
    const start = performance.now();
    await fetch("/bridge/portfolio", { method: "POST", headers: { "content-type": "application/json" }, body: "[]", signal: AbortSignal.timeout(5000) });
    return performance.now() - start;
  });
  assert.ok(ms < 1000, `a read took ${Math.round(ms)} ms`);

  // Every tab hears the one stream: each refetches what it shows.
  const before = tabs.map((tab) => tab.reads);
  host.emit({ effort: "Demo" });
  await until(() => tabs.every((tab, i) => tab.reads > before[i]), "every tab's refetch");

  // The tab holding the stream closes: another takes it over, and the rest still hear every change.
  for (const tab of tabs.splice(0, 1)) await tab.page.close();
  await until(() => host.streams.size === 1, "a new stream after the handover");
  await delay(300);
  assert.equal(host.streams.size, 1);
  const after = tabs.map((tab) => tab.reads);
  host.emit({ effort: "Demo" });
  await until(() => tabs.every((tab, i) => tab.reads > after[i]), "every remaining tab's refetch");
});

test("a page whose host does not answer says so and retries: it never shows sample data (EFT-287)", async (t) => {
  const host = await gateway(t);
  const context = await chromiumFor(t);
  const page = await context.newPage();
  let failing = true;
  // The page itself loads; its bridge does not answer, as a starved or restarting host's would not.
  await page.route("**/bridge", (route) => (failing ? route.abort("connectionreset") : route.continue()));
  await page.goto(`${host.url}/local/Demo`);
  await page.waitForSelector('[data-bridge-status][data-state="unreachable"]');
  assert.match(await page.locator("[data-bridge-status]").innerText(), /Can't reach Effort on this host/);
  assert.doesNotMatch(await page.title(), /Sample data/);
  assert.equal(await page.locator("#root").evaluate((root) => root.childElementCount), 0);
  failing = false;
  await page.getByRole("button", { name: "Try again now" }).click();
  await page.waitForFunction(() => document.getElementById("root")?.childElementCount > 0 && !document.querySelector("[data-bridge-status]"));
  assert.doesNotMatch(await page.title(), /Sample data/);
  assert.equal(await page.getByText("Sample data", { exact: true }).count(), 0);
});

test("sample data is there on purpose, with ?sample", async (t) => {
  const host = await gateway(t);
  const context = await chromiumFor(t);
  const page = await context.newPage();
  await page.goto(`${host.url}/?sample`);
  await page.waitForFunction(() => document.title.includes("Sample data"));
});
