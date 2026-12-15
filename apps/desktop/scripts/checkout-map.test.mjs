import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

// The checkout map and block chips against the built renderer, over two efforts of one project. Run with CHROMIUM_PATH
// pointing to an installed Chromium; MAP_EVIDENCE_DIR saves screenshots.
const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const origin = "https://checkout-map.invalid";
const at = new Date().toISOString();
const [sample] = await fixtureBridge.portfolio();
const demo = await fixtureBridge.board("Demo");
const project = { projectKey: '["local","/r/app"]', projectName: "App" };
const portfolio = [
  { ...sample, name: "Checkout", session: "Checkout", orchestrator: "block:o1", ...project },
  { ...sample, name: "Billing", session: "Billing", orchestrator: "block:o2", ...project },
];
const co = (path, over = {}) => ({ path, main: "/r/app", kind: path === "/r/app" ? "main" : "worktree", branch: null, head: "0123abcd", base: null,
  base_commit: null, parent: null, made_by: null, writer: null, helpers: [], writers: 0, blocks: [], changes: 0, pr: null, orphan: false, missing: false, ...over });
const blk = (id, name, role, state, checkout, checkout_role, over = {}) =>
  ({ ...demo.blocks[0], id, name, role, state, checkout, checkout_role, profile: role === "agent" ? "default" : null, parent: role === "agent" ? "block:o1" : null, prs: [], ...over });
const pr = (n, state, ci, merge_ready = false) => ({ repo: "o/app", n, url: `https://example.org/pull/${n}`, title: `PR ${n}`, state, ci, review: null, merge_ready, tickets: [], block: null, via: "burst" });
const boards = {
  Checkout: {
    ...demo, name: "Checkout", session: "Checkout", orchestrator: "block:o1", at,
    queue: [{ name: "payment-audit", after: "block:pay", after_name: "payment-form", status: "queued", task: "audit", checkout: "/w/payment-form" }],
    prs: [pr(41, "open", "pass", true), pr(42, "open", "pending"), pr(30, "merged", "pass")],
    inbox: [{ id: "ask:block:alt", kind: "ask", title: "alt asks", text: "Which base?", block: "block:alt", at }],
    blocks: [
      blk("block:o1", "Orchestrator", "orchestrator", "idle", "/r/app", "writer"),
      blk("block:pay", "payment-form", "agent", "working", "/w/payment-form", "writer", { branch: "payment-form" }),
      blk("block:rev", "reviewer", "agent", "idle", "/w/payment-form", "helper"),
      blk("block:alt", "payment-alt", "agent", "idle", "/w/payment-alt", "writer", { branch: "payment-alt" }),
      blk("block:cop", "copy-fix", "agent", "working", "/w/copy-fix", "writer"),
      blk("block:dup", "copy-second", "agent", "working", "/w/copy-fix", "helper"),
    ],
    checkouts: [
      co("/r/app", { branch: "main", writer: "Orchestrator", writers: 1, blocks: ["block:o1"], changes: 0 }),
      co("/w/payment-form", { branch: "payment-form", base: "main", made_by: "payment-form", writer: "payment-form", helpers: ["reviewer"], writers: 1,
        blocks: ["block:pay", "block:rev"], changes: 4, pr: { repo: "o/app", n: 41, state: "open", url: "https://example.org/pull/41" } }),
      co("/w/payment-alt", { fork: "payment-alt", branch: "payment-alt", base: "payment-form", parent: "/w/payment-form", made_by: "payment-alt", writer: "payment-alt",
        writers: 1, blocks: ["block:alt"], changes: 1 }),
      co("/w/copy-fix", { branch: "copy-fix", base: "main", made_by: "copy-fix", writer: "copy-fix", helpers: ["copy-second"], writers: 2,
        blocks: ["block:cop", "block:dup"], changes: 7, pr: { repo: "o/app", n: 42, state: "open", url: "https://example.org/pull/42" } }),
      co("/w/old-banner", { branch: "old-banner", base: "main", made_by: "old-banner", changes: 0, pr: { repo: "o/app", n: 30, state: "merged", url: "https://example.org/pull/30" } }),
      co("/w/stray", { branch: "spike", orphan: true, changes: 2 }),
      co("/w/gone", { branch: "gone", base: "main", made_by: "gone", missing: true, changes: null }),
    ],
  },
  Billing: {
    ...demo, name: "Billing", session: "Billing", orchestrator: "block:o2", at, prs: [], inbox: [],
    blocks: [
      blk("block:o2", "Billing lead", "orchestrator", "working", "/r/app", "writer"),
      blk("block:inv", "invoice-pdf", "agent", "working", "/w/invoice-pdf", "writer", { parent: "block:o2" }),
    ],
    checkouts: [
      co("/r/app", { branch: "main", writer: "Billing lead", writers: 1, blocks: ["block:o2"], changes: 0 }),
      co("/w/invoice-pdf", { branch: "invoice-pdf", base: "main", made_by: "invoice-pdf", writer: "invoice-pdf", writers: 1, blocks: ["block:inv"], changes: 12 }),
    ],
  },
};

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
const evidence = process.env.MAP_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });
try {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, colorScheme: "dark", reducedMotion, serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const calls = [];
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url()), path = resolve(out, "." + url.pathname);
      return url.origin === origin && path.startsWith(out + "/") && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
    });
    await page.exposeFunction("fixture", async (name, args) => {
      calls.push([name, ...args]);
      if (name === "portfolio") return portfolio;
      if (name === "board") return boards[args[0]] ?? fixtureBridge.board(args[0]);
      if (name === "checkoutActions") return ["merge-back", "abandon"]; // as a CLI that has them will answer
      if (name === "checkoutAction") return "merged payment-alt into payment-form";
      if (name === "burstCheck") {
        return { ...(await fixtureBridge.burstCheck(...args)), skills: [], unavailable: [],
          layout: { policy: "ask", checkout: args[1].after ? "/w/payment-form" : "/w/new-burst", role: "writer", refused: null } };
      }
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
    await map.locator('[data-lane="/w/invoice-pdf"]').waitFor(); // the other effort's board has come in

    // Lanes are checkouts: a fork under its parent, the rest under main; both efforts' lanes; the finished one folded.
    const lanes = await map.locator("[data-lane]").evaluateAll((els) => els.map((e) => e.getAttribute("data-lane")));
    assert.deepEqual(lanes, ["/r/app", "/w/copy-fix", "/w/invoice-pdf", "/w/payment-form", "/w/payment-alt", "/w/gone", "/w/stray"]);
    assert.equal(await map.locator('[data-trouble="two-writers"]').count(), 1); // copy-fix; two orchestrators in main are not two writers
    assert.equal(await map.locator('[data-trouble="missing"]').count(), 1);
    assert.equal(await map.locator('[data-trouble="orphan"]').count(), 1);
    assert.equal(await map.locator('[data-agent-state="needs-you"]').count(), 1);
    await map.locator('[data-lane="/w/payment-form"] [data-checkout-plan="queued"]').getByText("payment-audit").waitFor();

    await page.getByRole("button", { name: "Burst", exact: true }).click();
    const plan = page.getByRole("dialog", { name: "Start a burst" });
    await plan.locator('[data-checkout-plan="proposed"]').getByText(/\/w\/new-burst/).waitFor();
    assert.equal((await plan.getByRole("combobox", { name: "Checkout", exact: true }).innerText()).trim(), "Automatic");
    await plan.getByLabel("Task").fill("Check payment edge cases");
    await plan.getByRole("combobox", { name: "Run", exact: true }).click();
    await page.getByRole("option", { name: "After payment-form is accepted" }).click();
    await plan.locator('[data-checkout-plan="proposed"]').getByText(/after payment-form .*\/w\/payment-form/).waitFor();
    await map.locator('[data-lane="/w/payment-form"] [data-checkout-plan="proposed"]').waitFor();
    await plan.getByRole("button", { name: "Approve and queue", exact: true }).click();
    await plan.waitFor({ state: "hidden" });
    await map.locator('[data-checkout-plan="proposed"]').waitFor({ state: "detached" });
    const burst = calls.find(([name]) => name === "burst");
    assert.equal(burst?.[2].after, "block:pay");
    assert.equal(burst?.[2].dir, undefined);
    // State in words too, not colour alone.
    assert.match(await map.locator('[data-agent="block:alt"]').innerText(), /payment-alt\s*needs you/);
    const pulsing = await map.locator('[data-agent="block:pay"] svg').evaluate((e) => getComputedStyle(e).animationName);
    assert.equal(pulsing, reducedMotion === "reduce" ? "none" : "pulse");

    // Block chips: the checkout's name, branch and part, on the dashboard's Blocks rows.
    const chips = await page.locator("[data-checkout-chip]").allInnerTexts();
    assert.ok(chips.some((t) => /payment-form/.test(t) && /helper/.test(t)), chips.join(" | "));
    if (evidence && reducedMotion === "no-preference") await map.screenshot({ path: resolve(evidence, "checkout-map.png") });

    // Folded finished lanes open; a filter to one effort drops the other's lanes.
    await map.getByRole("button", { name: /1 finished checkout/ }).click();
    await map.locator('[data-lane="/w/old-banner"][data-finished]').waitFor();
    if (evidence && reducedMotion === "no-preference") await map.screenshot({ path: resolve(evidence, "checkout-map-unfolded.png") });
    await page.getByRole("button", { name: "This effort", exact: true }).click();
    assert.equal(await map.locator('[data-lane="/w/invoice-pdf"]').count(), 0);
    await page.getByRole("button", { name: "Project", exact: true }).click();

    // A lane's menu: the CLI's commands that apply; running one goes through the bridge with the effort and path.
    await map.locator('[data-lane-name="payment-alt"]').click();
    const menu = page.getByRole("menu");
    await menu.getByRole("menuitem", { name: "Merge back" }).waitFor();
    assert.equal(await menu.getByRole("menuitem", { name: /Fork/ }).count(), 0); // not in this CLI: not offered
    if (evidence && reducedMotion === "no-preference") await page.screenshot({ path: resolve(evidence, "checkout-map-menu.png") });
    await menu.getByRole("menuitem", { name: "Merge back" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Merge back" }).click();
    await page.getByText("merged payment-alt into payment-form").waitFor();
    assert.deepEqual(calls.find(([n]) => n === "checkoutAction"), [
      "checkoutAction", "Checkout", "merge-back", "/w/payment-alt", undefined,
      { main: "/r/app", branch: "payment-alt", head: "0123abcd", parent: "/w/payment-form", baseCommit: null, fork: "payment-alt" },
    ]);

    // A dot opens its agent's chat, in its own effort.
    await map.locator('[data-agent="block:inv"]').click();
    await page.waitForURL(/#\/local\/Billing\/block%3Ainv|#\/local\/Billing\/block:inv/);
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("checkout map: ok");
} finally {
  await browser.close();
}
