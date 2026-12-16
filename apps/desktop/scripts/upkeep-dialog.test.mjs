// EFT-311, EFT-348: long effort, burst and checkout names stay inside the cleanup dialogs (Sweep, Retire, Doctor, Archive
// effort), and the reason a checkout was kept stays readable. Run against the built renderer with CHROMIUM_PATH
// pointing to an installed Chromium; RENDERER_DIR points at another build (main's, to see it fail);
// UPKEEP_DIALOG_EVIDENCE_DIR saves screenshots.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const evidence = process.env.UPKEEP_DIALOG_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });
const origin = "https://upkeep-dialog.invalid";
const [summary] = await fixtureBridge.portfolio();

// 64 characters: the longest effort or burst name. Branch names and worktree paths are made from it.
const long = "Payments-reconciliation-ledger-migration-and-backfill-for-EU-v2x";
assert.equal(long.length, 64);
const slug = long.toLowerCase();
const tree = `/Users/you/worktrees/Effort-${slug}`;
const lines = {
  sweep: [
    `would remove ${tree} and branch ${slug} (#1234 merged)`,
    `would retire ${long} → ${tree}`,
    `would forget 1 finished burst: ${long}`,
    `kept ${tree}-2: the checkout of ${long}, an effort still running on this repository`,
    `kept ${long}: uncommitted changes in ${tree}/packages/ui/src/components/dashboard/DashboardActions.tsx`,
    `a line sweep does not know yet, naming ${tree}/with/a/very/long/path/and/no/spaces/at/all/${slug}`,
  ],
  retire: [`would retire ${long} → ${tree}`],
  doctor: [`${long}: its checkout ${tree} is gone`],
  close: [
    `would close ${long} (agent)`,
    "would write the final handoff",
    `would kill the Rex session ${long}`,
    `would keep worktree ${long} (${tree})`,
    `would keep local branch ${slug}`,
    `would keep the effort config /Users/you/.rex-effort/efforts/${long}.json`,
  ],
};
const bridge = {
  ...fixtureBridge,
  upkeepPreview: async (_effort, action) => ({
    lines: lines[action],
    resources: lines[action].map((_, i) => ({ id: String(i).repeat(64), fingerprint: "0".repeat(64), label: long })),
  }),
  doctor: async () => lines.doctor,
};

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
const failures = [];
try {
  for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: "dark" });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      const path = resolve(out, "." + url.pathname);
      return url.origin === origin && path.startsWith(out + "/") && existsSync(path)
        ? route.fulfill({ path })
        : route.fulfill({ status: 404, body: "" });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.exposeFunction("fixtureCall", async (name, args) => bridge[name](...args));
    await page.addInitScript((methods) => {
      window.rexEffort = Object.fromEntries(methods.map((name) => [name, (...args) => window.fixtureCall(name, args)]));
      window.rexEffort.onChange = () => () => {};
      window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
    }, Object.keys(bridge));
    await page.goto(`${origin}/index.html#/${summary.host}/${summary.name}`);
    for (const [label, title] of [["Sweep", "Sweep"], ["Retire", "Retire"], ["Doctor", "Doctor"], ["Archive effort", "Archive effort"]]) {
      const where = `${title} at ${width}px`;
      // The More actions menu has every cleanup action at every width (wide windows show some as buttons too).
      await page.getByRole("button", { name: "More actions", exact: true }).click();
      await page.getByRole("menuitem", { name: label, exact: true }).click();
      const dialog = page.getByRole("dialog", { name: title });
      await dialog.waitFor();
      await dialog.getByText(long.slice(0, 20)).first().waitFor();
      await page.waitForTimeout(300); // the open transition
      if (evidence) await dialog.screenshot({ path: join(evidence, `${title.toLowerCase().replace(/ /g, "-")}-${width}.png`) });
      const found = await dialog.evaluate((popup) => {
        const box = popup.getBoundingClientRect();
        const overflowing = [];
        for (const el of popup.querySelectorAll("*")) {
          const r = el.getBoundingClientRect();
          if (!r.width || getComputedStyle(el).position === "fixed") continue;
          if (r.right > box.right + 0.5 || r.left < box.left - 0.5) overflowing.push(`${el.tagName.toLowerCase()} "${(el.textContent || "").slice(0, 50)}" ${Math.round(r.left)}-${Math.round(r.right)} outside ${Math.round(box.left)}-${Math.round(box.right)}`);
        }
        const scroll = [...popup.querySelectorAll("[data-slot=scroll-area-viewport]")].filter((v) => v.scrollWidth > v.clientWidth + 1).map((v) => `scrolls sideways: ${v.scrollWidth} > ${v.clientWidth}`);
        // Text cut off with an ellipsis hides what the row says (the reason a checkout was kept).
        const cut = [...popup.querySelectorAll("*")].filter((el) => getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1).map((el) => `cut off: "${el.textContent?.slice(0, 50)}"`);
        return [...overflowing, ...scroll, ...cut];
      });
      if (found.length) failures.push(`${where}:\n  ${found.slice(0, 6).join("\n  ")}`);
      // EFT-348: Archive lists what it will do in the app's words, never the engine's CLI dry-run lines.
      if (title === "Archive effort") {
        const text = await dialog.innerText();
        if (/\bwould (close|write|kill|keep)\b/.test(text)) failures.push(`${where}: shows the CLI's dry-run lines`);
        if (!text.includes(`Close ${long} (agent)`) || !text.includes(`Kill the Rex session ${long}`))
          failures.push(`${where}: does not say what Archive will do`);
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await browser.close();
}
assert.deepEqual(failures, [], "long names leave their dialog:\n" + failures.join("\n"));
console.log("upkeep dialogs keep 64-character names inside at 1280 and 390 px");
