import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "/opt/node22/lib/node_modules/playwright/index.mjs";
const repo = "/home/user/Effort";
const { fixtureBridge } = await import(repo + "/engine/node/src/shared/fixtureBridge.ts");
const { projectContextText } = await import(repo + "/engine/node/src/engine/projectContext.ts");
const starter = JSON.parse(readFileSync(repo + "/engine/node/starter/burst.json", "utf8"));
const fill = (t, v) => t.replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
const root = "/Users/connor/Development/core/Effort";
const project = {
  key: JSON.stringify(["local", root]), host: "local", root, name: "Effort", jj_enabled: false,
  folders: [{ path: root, repo: "connorbell133/Effort", prefixes: ["EFT"] }],
  burst: { default: "backend", checkout_policy: { mode: "automatic", max_checkouts: 4 } },
  linear_projects: [{ id: "fa5b2192-e9b8", name: "Dogfood fixes, December 2026" }], conflicts: [],
  bootstrap: { copy: [".env"], setup: "pnpm install" },
};
const variant = process.argv[2];
const context = fill(starter.texts.project_context, { context: variant === "before" ? JSON.stringify(project) : projectContextText(project) });
const out = resolve(repo + "/apps/desktop/out/renderer");
const origin = "https://handoff-proof.invalid";
const [summary] = await fixtureBridge.portfolio();
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" in {} ? undefined : undefined });
for (const [w, h] of [[1280, 900], [390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: "dark", deviceScaleFactor: 2 });
  await ctx.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const path = resolve(out, "." + url.pathname);
    return url.origin === origin && path.startsWith(out + "/") && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
  });
  const page = await ctx.newPage();
  await page.exposeFunction("fixtureCall", async (name, args) => {
    const r = await fixtureBridge[name](...args);
    if (name === "handoff") {
      const lines = r.text.split("\n");
      const i = lines.indexOf("## Blocks");
      const sep = variant === "before" ? [context] : [context, ""];
      lines.splice(i, 0, ...sep, starter.texts.orchestrator.split("\n")[0], "");
      return { ...r, text: lines.join("\n") };
    }
    return r;
  });
  await page.addInitScript((methods) => {
    window.rexEffort = Object.fromEntries(methods.map((n) => [n, (...a) => window.fixtureCall(n, a)]));
    window.rexEffort.onChange = () => () => {};
    window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
  }, Object.keys(fixtureBridge));
  await page.goto(`${origin}/index.html#/${summary.host}/${summary.name}`);
  const heading = page.getByText("Project context", { exact: false }).first();
  await heading.waitFor({ timeout: 15000 });
  await heading.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -80));
  await page.waitForTimeout(800);
  const box = await heading.evaluate((e) => { let n = e; while (n && n.parentElement && n.parentElement.innerText.length < 4000) n = n.parentElement; const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
  await heading.evaluate((e) => e.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `/tmp/proof/${variant}-${w}.png` });
  await ctx.close();
}
await browser.close();
console.log("ok", variant);
