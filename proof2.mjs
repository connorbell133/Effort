import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
const require = createRequire("/home/user/Effort/apps/desktop/package.json");
const { chromium } = require("playwright-core");
const { fixtureBridge } = await import("/home/user/Effort/engine/node/src/shared/fixtureBridge.ts");
const [out, shot] = process.argv.slice(2);
const origin = "https://checkout-map.invalid";
const at = new Date().toISOString();
const [sample] = await fixtureBridge.portfolio();
const demo = await fixtureBridge.board("Demo");
const portfolio = [{ ...sample, name: "Checkout", session: "Checkout", orchestrator: "block:o1", projectKey: '["local","/r/app"]', projectName: "App" }];
const co = (path, over = {}) => ({ path, main: "/r/app", kind: path === "/r/app" ? "main" : "worktree", branch: null, head: "0123abcd", base: null,
  base_commit: null, parent: null, made_by: null, writer: null, helpers: [], writers: 0, blocks: [], changes: 0, pr: null, orphan: false, missing: false, ...over });
const blk = (id, name, role, state, checkout) => ({ ...demo.blocks[0], id, name, role, state, checkout, checkout_role: "writer", profile: null, parent: null, prs: [] });
const board = {
  ...demo, name: "Checkout", session: "Checkout", orchestrator: "block:o1", at, prs: [], inbox: [], queue: [],
  blocks: [blk("block:o1", "Orchestrator", "orchestrator", "idle", "/r/app"), blk("block:pay", "payment-form", "agent", "working", "/w/payment-form"), blk("block:fix", "fix-helper", "agent", "working", "/w/billing-fix")],
  checkouts: [
    co("/r/app", { branch: "main", writer: "Orchestrator", writers: 1, blocks: ["block:o1"] }),
    co("/w/payment-form", { branch: "payment-form", base: "main", made_by: "payment-form", writer: "payment-form", writers: 1, blocks: ["block:pay"], changes: 2 }),
    // Billing's worktrees, as the engine lists them for this effort: another effort's records name them.
    co("/w/billing-two", { branch: "two", elsewhere: { effort: "Billing", what: "its burst two" } }),
    co("/w/billing-fix", { branch: "fix", writer: "fix", writers: 1, blocks: ["block:fix"], changes: 1, elsewhere: { effort: "Billing", what: "its burst fix" } }),
    co("/w/billing-lead", { branch: "billing", changes: 3, elsewhere: { effort: "Billing", what: "its own checkout" } }),
  ],
};
const browser = await chromium.launch({ headless: true, executablePath: "/opt/pw-browsers/chromium" });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark", deviceScaleFactor: 2, serviceWorkers: "block" });
const page = await context.newPage();
await page.route("**/*", (route) => {
  const url = new URL(route.request().url()), path = resolve(out, "." + url.pathname);
  return url.origin === origin && path.startsWith(out + "/") && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
});
await page.exposeFunction("fixture", async (name, args) => {
  if (name === "portfolio") return portfolio;
  if (name === "board") return args[0] === "Checkout" ? board : fixtureBridge.board(args[0]);
  if (name === "checkoutActions") return ["merge-back", "abandon"];
  return fixtureBridge[name]?.(...args);
});
await page.addInitScript((methods) => {
  window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixture(name, args)]));
  window.rexEffort.onChange = () => () => {};
  window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
}, [...Object.keys(fixtureBridge)]);
await page.goto(origin + "/index.html#/local/Checkout/");
const map = page.locator("[data-checkout-map]");
await map.waitFor();
await map.locator('[data-lane="/w/payment-form"]').waitFor();
await page.waitForTimeout(500);
const lanes = await map.locator("[data-lane]").evaluateAll((els) => els.map((e) => e.getAttribute("data-lane")));
console.log(JSON.stringify(lanes));
await map.screenshot({ path: shot });
await browser.close();
