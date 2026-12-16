// Proof for EFT-289: the desktop renderer of a tree, driven in Chromium over the fixture bridge.
// node capture.mjs <tree> <out-prefix>
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "/opt/node22/lib/node_modules/playwright/index.mjs";
const [, , tree, prefix] = process.argv;
const out = tree + "/apps/desktop/out/renderer";
const { fixtureBridge } = await import(tree + "/engine/node/src/shared/fixtureBridge.ts");
const fixtures = await import(tree + "/engine/node/src/shared/fixtures.ts");
const home = fixtures.board("Demo");
const lead = home.blocks[0];
const burst = { ...lead, id: "block:00000000-0000-4000-8000-0000000000b1", name: "qa-s2-b1", role: "agent", state: "working", prs: [], checkout: "/demo/qa-s2-b1", checkout_role: "writer" };
const reset = () => { home.blocks = [lead, burst]; };
reset();
const id = "a".repeat(64), fingerprint = "b".repeat(64);
const preview = async () => ({ lines: await fixtureBridge.closeEffort("Demo", true), resources: [{ id, fingerprint, label: "Demo effort" }] });
let apply = async () => { throw Error("unset"); };
const origin = "https://archive-fixture.invalid";
const browser = await chromium.launch();
const shoot = async (name, act) => {
  reset();
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(15000);
  await page.route("**/*", route => {
    const url = new URL(route.request().url()), path = resolve(out, "." + url.pathname);
    return url.origin === origin && path.startsWith(out + "/") && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
  });
  await page.exposeFunction("call", async (method, ...args) => {
    if (method === "upkeepPreview") return preview();
    if (method === "upkeepApply") return apply();
    return fixtureBridge[method]?.(...args);
  });
  await page.addInitScript(methods => {
    const listeners = new Set();
    window.rexEffort = Object.fromEntries(methods.map(n => [n, (...a) => window.call(n, ...a)]));
    window.rexEffort.onChange = cb => { listeners.add(cb); return () => listeners.delete(cb); };
    window.emitChange = c => { for (const cb of listeners) cb(c); };
    window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
  }, Object.keys(fixtureBridge));
  await page.goto(origin + "/index.html#/local/Demo");
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Archive effort" }).click();
  await page.getByText("would close qa-s2-b1 (agent)").waitFor();
  await act(page);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${prefix}-${name}.png` });
  console.log(name, JSON.stringify(await page.getByRole("dialog", { name: "Archive effort", exact: true }).innerText()));
  await page.close();
};

// 1. The orchestrator retires the burst while the press is answered: stale, then the retire finishes.
await shoot("stale-then-retired", async page => {
  apply = async () => ({ lines: ["kept Demo effort: it changed since the preview"], resources: [{ id, label: "Demo effort", status: "stale", reason: "it changed since the preview" }] });
  await page.getByRole("button", { name: "Archive effort" }).last().click();
  await page.getByText("it changed since the preview").first().waitFor();
  await page.waitForTimeout(1000);
  // The retire lands: the burst's block leaves the Board.
  home.blocks = [lead];
  await page.evaluate(() => window.emitChange({ effort: "Demo" }));
  await page.waitForTimeout(1500);
});

// 2. A press while another cleanup of the effort holds the lock (main's engine answered this with a 500).
await shoot("cleanup-busy-error", async page => {
  apply = async () => { throw Error("Another cleanup is in progress for this effort. Preview again after it finishes."); };
  await page.getByRole("button", { name: "Archive effort" }).last().click();
  await page.waitForTimeout(600);
});

// 3. The same press on this branch's engine: a typed answer on the resource, no failed request.
await shoot("cleanup-busy-result", async page => {
  apply = async () => ({ lines: ["Another cleanup of this effort is still running. Preview again after it finishes."],
    resources: [{ id, label: "previewed resource", status: "stale", reason: "another cleanup of this effort was still running" }] });
  await page.getByRole("button", { name: "Archive effort" }).last().click();
  await page.getByText("another cleanup of this effort was still running").waitFor();
});
await browser.close();
