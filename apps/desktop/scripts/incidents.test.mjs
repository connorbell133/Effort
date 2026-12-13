// Run pnpm build first. Use CHROMIUM_PATH for a system Chromium.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const renderer = fileURLToPath(new URL("../out/renderer", import.meta.url));
const origin = "https://incident-fixture.invalid";
const secret = "incidents-seeded-secret https://example.invalid/private-repo token-123 terminal-output";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  let brokenSetup = false;
  const requests = [];
  page.on("request", request => requests.push({ url: request.url(), data: request.postData(), method: request.method() }));
  await page.route("**/*", route => {
    const url = new URL(route.request().url()), path = resolve(renderer, "." + url.pathname);
    if (url.origin !== origin) return route.fulfill({ status: 404, body: "" });
    if (path.startsWith(renderer + "/") && existsSync(path) && statSync(path).isFile() && extname(path) !== ".html")
      return route.fulfill({ path });
    if (!extname(url.pathname) || extname(url.pathname) === ".html") {
      // The HTTP bridge adds a root base to the relative asset URLs also used by file://.
      return route.fulfill({ contentType: "text/html",
        body: readFileSync(resolve(renderer, "index.html"), "utf8").replace("<head>", '<head><base href="/" />') });
    }
    return route.fulfill({ status: 404, body: "" });
  });
  await page.exposeFunction("incidentFixture", async (name, ...args) => {
    if (name === "setupStatus" && brokenSetup) {
      const setup = await fixtureBridge.setupStatus();
      return { ...setup, items: [{ ...setup.items[0], label: { seeded: secret } }] };
    }
    return typeof fixtureBridge[name] === "function" ? fixtureBridge[name](...args) : null;
  });
  await page.addInitScript(() => {
    window.rexEffort = new Proxy({}, {
      get: (_target, name) => ["onChange", "onPatch"].includes(name)
        ? () => () => {}
        : (...args) => window.incidentFixture(name, ...args),
    });
  });
  await page.goto(origin + "/settings/setup");
  await page.getByText("View local incident history").click();
  await page.getByText("No local incidents.").waitFor();
  await page.evaluate(secret => {
    const fail = () => {
      const error = new Error(secret);
      error.stack = `Error: ${secret}\n    at show (/src/renderer/src/components/dashboard/BurstDialog.tsx:100:12)`;
      return error;
    };
    const sameError = fail();
    for (const error of [sameError, sameError, fail()])
      window.dispatchEvent(new ErrorEvent("error", { error, message: secret, filename: secret }));
    window.dispatchEvent(new PromiseRejectionEvent("unhandledrejection", {
      promise: Promise.resolve(), reason: new Error(secret),
    }));
  }, secret);
  await page.getByText("View local incident history").click();
  await page.getByText("View local incident history").click();
  const history = async () => JSON.parse(await page.locator("details pre").textContent());
  await page.locator("details pre").waitFor();
  let preview = await history();
  assert.equal(preview.scope, "browser");
  assert.equal(preview.incidents.find(row => row.code === "renderer.error")?.count, 2);
  assert.equal(preview.incidents.find(row => row.code === "renderer.error")?.frame, "renderer.dashboard");
  assert.equal(preview.incidents.find(row => row.code === "renderer.rejection")?.count, 1);
  assert.ok(!JSON.stringify(preview).includes(secret));

  brokenSetup = true;
  await page.reload();
  await page.getByRole("heading", { name: "Effort could not display this view" }).waitFor();
  await page.getByText("View local incident history").click();
  await page.locator("details pre").waitFor();
  preview = await history();
  assert.equal(preview.incidents.find(row => row.code === "renderer.boundary")?.count, 1);
  assert.ok(!JSON.stringify(preview).includes(secret));

  await page.route("**/assets/main-*.js", route => route.abort());
  await page.reload();
  await page.getByRole("heading", { name: "Effort could not start" }).waitFor();
  await page.getByText("View local incident history").click();
  await page.locator("details pre").waitFor();
  preview = await history();
  assert.equal(preview.incidents.find(row => row.code === "renderer.bootstrap")?.count, 1);
  assert.ok(!JSON.stringify(preview).includes(secret));
  assert.ok(requests.every(request => request.method === "GET" && request.data === null && !request.url.includes(secret)));
  console.log("Production Chromium: boundary, global error, rejection and bootstrap failures recorded locally without event payloads on the network.");
} finally {
  await browser.close();
}
