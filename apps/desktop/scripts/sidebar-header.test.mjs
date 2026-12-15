// A new effort's sidebar, a block page in a plain Rex session and the block breadcrumb at laptop widths, in the
// production renderer with fixture data (EFT-269, EFT-270, EFT-271). Run after `pnpm --dir apps/desktop build`:
//   CHROMIUM_PATH=/path/to/chromium node apps/desktop/scripts/sidebar-header.test.mjs
// RENDERER_DIR points at another build (a main checkout, for before shots); PROOF_DIR saves screenshots.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const proof = process.env.PROOF_DIR ? resolve(process.env.PROOF_DIR) : null;
if (proof) mkdirSync(proof, { recursive: true });
const check = process.env.CHECK !== "0"; // CHECK=0 only captures (a before build fails the checks by design)
const origin = "https://sidebar-header-fixture.invalid";

const [demo] = await fixtureBridge.portfolio();
const demoBoard = await fixtureBridge.board("Demo");
const orch = "block:qa-orchestrator", burst = "block:qa-burst", window5 = "block:01a2675d-window", longBurst = "block:qa-long";
const longName = "qa a burst whose name is far longer than any header could ever hold in one line";
const base = demoBoard.blocks[0];
const summary = (name, extra = {}) => ({ ...demo, name, session: name, last_activity: null, ...extra });
const portfolio = [
  { ...demo },
  summary("qa-throwaway", { orchestrator: orch, live_bursts: 1 }),
  summary("Effort App", { effort: false, orchestrator: null }),
];
const checkout = (path, branch, writer, blocks) => ({ path, main: "/qa", kind: "worktree", branch, head: null, base: null,
  base_commit: null, parent: null, made_by: null, writer, helpers: [], writers: 1, blocks, changes: 0, pr: null, orphan: false, missing: false });
const boards = {
  "qa-throwaway": { ...demoBoard, name: "qa-throwaway", session: "qa-throwaway", orchestrator: orch, prs: [], inbox: [],
    blocks: [
      { ...base, id: orch, name: "Orchestrator", prs: [], harness: "claude", cwd: "/qa", checkout: "/qa" },
      { ...base, id: burst, name: "qa über-long burst name check", role: "agent", parent: orch, profile: "writer", prs: [],
        harness: "claude", state: "working", transcript: "/qa/burst.jsonl", cwd: "/qa/wt", checkout: "/qa/wt", checkout_role: "writer" },
      { ...base, id: longBurst, name: longName, role: "agent", parent: orch, profile: "writer", prs: [],
        harness: "claude", state: "working", transcript: "/qa/long.jsonl", cwd: "/qa/wt", checkout: "/qa/wt", checkout_role: "writer" },
    ],
    checkouts: [checkout("/qa", "main", "Orchestrator", [orch]), checkout("/qa/wt", "eft-271-breadcrumb", "qa über-long burst name check", [burst])],
  },
  "Effort App": { ...demoBoard, name: "Effort App", session: "Effort App", orchestrator: null, prs: [], inbox: [], checkouts: [],
    blocks: [{ ...base, id: window5, name: "Window 5c46cf03", role: "agent", prs: [], harness: "claude", cwd: "/Users/you/Effort", checkout: null }] },
};
const call = (name, args) => {
  if (name === "portfolio") return portfolio;
  if (name === "board" && boards[args[0]]) return boards[args[0]];
  if (name === "transcript" || name === "chat") return [];
  return fixtureBridge[name](...args);
};

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
const failures = [];
const expect = (ok, message) => { if (!ok) failures.push(message); };
try {
  const open = async (viewport, hash) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: proof ? 2 : 1, colorScheme: "dark", reducedMotion: "reduce", serviceWorkers: "block" });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url()), path = resolve(out, "." + url.pathname);
      return url.origin === origin && path.startsWith(out + "/") && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.exposeFunction("fixtureCall", (name, args) => call(name, args));
    await page.addInitScript((methods) => {
      window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
      window.rexEffort.onChange = () => () => {};
      window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
    }, Object.keys(fixtureBridge));
    await page.goto(`${origin}/index.html#${hash}`);
    return { page, close: () => context.close() };
  };
  const shot = async (page, name) => {
    if (!proof) return;
    await page.waitForTimeout(400); // popups and fades settle (a spinner's animation never finishes)
    await page.screenshot({ path: resolve(proof, `${name}.png`) });
  };

  // EFT-269: a new effort with only its Orchestrator lists it under the effort, as the dashboard does.
  {
    const { page, close } = await open({ width: 1280, height: 720 }, "/local/Demo");
    const folder = page.locator('[data-sidebar-row="folder:local:Demo"]');
    await folder.waitFor();
    await page.getByText("Blocks", { exact: true }).first().waitFor();
    await page.waitForTimeout(500);
    await shot(page, "269-new-effort-sidebar");
    expect(await page.getByText("No blocks", { exact: true }).count() === 0, "269: the sidebar says No blocks under a new effort");
    expect(await page.locator(`[data-sidebar-row="${demoBoard.orchestrator}"]`).count() === 1,
      "269: the sidebar does not list the new effort's Orchestrator");
    await close();
  }

  // EFT-270: a block in a plain Rex session says which session it is in, and that Effort doesn't manage it.
  for (const [name, hash] of [["270-unmanaged-block", `/local/Effort%20App/${encodeURIComponent(window5)}`],
    ["270-unmanaged-block-gone", `/local/Effort%20App/${encodeURIComponent("block:closed-since")}`]]) {
    const { page, close } = await open({ width: 1280, height: 720 }, hash);
    const header = page.locator("header").first();
    await header.waitFor();
    await page.waitForTimeout(800);
    await shot(page, name);
    const text = await header.innerText();
    expect(!text.includes("No active effort"), `${name}: the header says No active effort`);
    expect(text.includes("Effort App"), `${name}: the header does not name the session`);
    expect(/not an effort/i.test(text), `${name}: the header does not say Effort doesn't manage the session`);
    await close();
  }

  // EFT-271: at 1200 px with the right panel open, the current block reads whole and earlier segments give way.
  for (const width of [1200, 1440]) {
    const { page, close } = await open({ width, height: 800 }, `/local/qa-throwaway/${encodeURIComponent(burst)}`);
    const crumb = page.getByRole("navigation", { name: "Block breadcrumb" });
    await crumb.waitFor();
    await page.waitForTimeout(500);
    await shot(page, `271-breadcrumb-${width}`);
    const segments = await crumb.locator('[data-slot="workspace-breadcrumb-text"]').evaluateAll((els) =>
      els.map((el) => ({ text: el.textContent, cut: el.scrollWidth > el.clientWidth, width: el.getBoundingClientRect().width, full: (() => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().width; })() })));
    console.log(JSON.stringify({ width, segments }));
    const current = segments.at(-1);
    expect(current?.text === "qa über-long burst name check" && !current.cut && current.full <= current.width, `271 at ${width}: the current block is cut (${JSON.stringify(current)})`);
    expect(segments.filter((s) => s.text !== "/").every((s) => s.width >= 16), `271 at ${width}: a segment collapsed to nothing`);
    if (width >= 1440) expect(segments.every((s) => !s.cut), `271 at ${width}: a segment is cut with room to spare`);
    // The full names stay on hover (tooltip) and to screen readers (labels).
    expect(await crumb.getByRole("button", { name: "Open qa-throwaway" }).count() === 1, `271 at ${width}: the effort has no full-name label`);
    expect(await crumb.getByRole("button", { name: "Open parent block: Orchestrator" }).count() === 1, `271 at ${width}: the parent has no full-name label`);
    await close();
  }
  // A name longer than the row truncates with an ellipsis inside the breadcrumb, never clipped past its edge.
  {
    const { page, close } = await open({ width: 1200, height: 800 }, `/local/qa-throwaway/${encodeURIComponent(longBurst)}`);
    const crumb = page.getByRole("navigation", { name: "Block breadcrumb" });
    await crumb.waitFor();
    await page.waitForTimeout(500);
    await shot(page, "271-breadcrumb-1200-long-name");
    const m = await crumb.evaluate((nav) => {
      const texts = [...nav.querySelectorAll('[data-slot="workspace-breadcrumb-text"]')];
      const title = texts.at(-1), edge = nav.getBoundingClientRect().right;
      return { right: title.getBoundingClientRect().right, edge, cut: title.scrollWidth > title.clientWidth,
        earlier: texts.slice(0, -1).filter((t) => t.textContent !== "/").map((t) => t.getBoundingClientRect().width) };
    });
    console.log(JSON.stringify({ long: m }));
    expect(m.cut && m.right <= m.edge + 0.5, `271 long name: not truncated inside the breadcrumb (${JSON.stringify(m)})`);
    expect(m.earlier.every((w) => w >= 16), `271 long name: an earlier segment collapsed (${JSON.stringify(m)})`);
    await close();
  }
  if (check) assert.deepEqual(failures, []);
  else console.log(JSON.stringify({ failures }, null, 1));
} finally {
  await browser.close();
}
