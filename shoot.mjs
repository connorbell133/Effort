// Usage: node shoot.mjs <renderer dir> <before|after> <out dir>
import { existsSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { chromium } from "/opt/node22/lib/node_modules/playwright/index.mjs";
import { fixtureBridge } from "/home/user/Effort/engine/node/src/shared/fixtureBridge.ts";

const [out, which, dest] = process.argv.slice(2);
mkdirSync(dest, { recursive: true });
const origin = "https://proof-fixture.invalid";
const oldSlug = (n) => n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const newSlug = (n) => n.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const slug = which === "after" ? newSlug : oldSlug;
const codex = [{ agent: "codex", kind: "codex", models: [{ id: "gpt-6.2-sol", label: "GPT-6.2-Sol", description: "" }, { id: "gpt-6.2-mini", label: "GPT-6.2-Mini", description: "" }], efforts: ["low", "medium", "high"] }];

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" in {} ? undefined : undefined });
async function open(desktop, path) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2 });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url()), p = resolve(out, "." + url.pathname);
    if (url.origin !== origin) return route.fulfill({ status: 404, body: "" });
    return p.startsWith(out + "/") && existsSync(p) && !url.pathname.endsWith("/") && url.pathname !== "/new" ? route.fulfill({ path: p }) : route.fulfill({ path: join(out, "index.html") });
  });
  await page.exposeFunction("fx", async (name, ...args) => {
    if (name === "newTargets") return codex;
    if (name === "newEffort") throw new Error(`${args[0].dir} is not a directory`);
    if (name === "burstCheck") {
      const base = await fixtureBridge.burstCheck(...args);
      const n = args[1].name || "BURST-3";
      // As the branch's engine: after this change it refuses a name with no ASCII letter or digit, or over 64.
      if (which === "after" && (!slug(n) || n.length > 64)) return { ...base, layout: { refused: null, error: "'" + n + "': refused" } };
      return { ...base, layout: { policy: "automatic", new: true, role: "writer", checkout: "/Users/you/worktrees/demo-" + slug(n), branch: slug(n), base_commit: "338e1dab12", refused: null } };
    }
    return fixtureBridge[name]?.(...args);
  });
  const methods = [...Object.keys(fixtureBridge).filter((m) => m !== "onChange"), ...(desktop ? ["newTargets"] : [])];
  await page.addInitScript(([methods, desktop]) => {
    window.rexEffort = Object.fromEntries(methods.map((n) => [n, (...a) => window.fx(n, ...a)]));
    window.rexEffort.onChange = () => () => {};
    if (desktop) window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
  }, [methods, desktop]);
  await page.goto(origin + (path.startsWith("#") ? "/index.html" + path : path));
  return page;
}
const shot = (page, name) => page.screenshot({ path: join(dest, `${which}-${name}.png`) });

// 1. New effort, empty, desktop with only Codex ready.
let page = await open(true, "#/new");
await page.getByRole("button", { name: /Start effort/ }).waitFor();
await page.waitForTimeout(500);
await shot(page, "1-new-effort-empty");
// 2. A name the rule refuses.
await page.locator("#new-effort-name").fill(".");
await page.waitForTimeout(200);
await shot(page, "2-name-dot");
// 3. A folder that doesn't exist, after Start.
await page.locator("#new-effort-name").fill("Payments v2");
await page.locator("#new-effort-dir").fill("/Users/connor/nope");
await page.keyboard.press("Escape");
const opt = page.getByRole("option", { name: /GPT-6.2-Sol/ });
if (await opt.count()) await opt.first().click();
await page.waitForTimeout(200);
const start = page.getByRole("button", { name: /Start effort/ });
if (await start.isEnabled()) await start.click();
await page.waitForTimeout(400);
await shot(page, "3-missing-folder");
await page.waitForTimeout(6000);
await shot(page, "3b-missing-folder-6s-later");
await page.close();

// 4. Browser client: no model picker.
page = await open(false, "/new");
await page.getByRole("button", { name: /Start effort/ }).waitFor();
await page.waitForTimeout(500);
await shot(page, "4-browser-new-effort");
await page.close();

// 5. Burst names.
page = await open(true, "#/local/Demo");
await page.getByRole("button", { name: "Burst", exact: true }).click();
await page.locator("#burst-task").fill("add a done(index) function with a test");
for (const [n, label] of [["ünï 🚀", "5-burst-unicode"], ["🚀", "6-burst-emoji"], ["x".repeat(300), "7-burst-300"]]) {
  await page.locator("#burst-name").fill(n);
  await page.waitForTimeout(900);
  await page.getByRole("dialog").screenshot({ path: join(dest, `${which}-${label}.png`) });
}
await browser.close();
