// A reload or deep link opens what its address names, on the host it names (EFT-315, EFT-316, EFT-317): an effort
// with a dot in its name, a link with broken percent-encoding, and a link whose host segment is not the host of its
// effort. Serves the built renderer through the real gateway (serveBridge) over HTTP, as `rex-effort serve --http`
// does, with fixture handlers, and opens each link in Chromium as a reload would.
// Run `pnpm --dir apps/desktop build` first. CHROMIUM_PATH points to an installed Chromium; RENDERER_DIR to another
// build (main's, to see it fail); HOST_LINKS_PROOF_DIR also saves a screenshot of each page.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { serveBridge } from "@effort/gateway/node";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const proof = process.env.HOST_LINKS_PROOF_DIR;

// This Mac has "Demo" and "v1.2"; one connection, "studio", has "Board@studio".
const [demo] = await fixtureBridge.portfolio();
const dotted = { ...demo, name: "v1.2", session: "v1.2" };
const remote = { ...demo, name: "Board@studio", session: "Board", host: "studio" };
const atSign = { ...demo, name: "release@qa", session: "release@qa" }; // a plain Rex session; no connection "qa"
const boards = [];
const handlers = Object.fromEntries(Object.entries(fixtureBridge).filter(([, f]) => typeof f === "function" && !f.name.startsWith("on")));
delete handlers.onChange;
delete handlers.onPatch;
Object.assign(handlers, {
  portfolio: async () => [demo, dotted, remote, atSign],
  hosts: async () => [{ name: "studio", url: "http://studio.example.ts.net:5199", state: "up", version: null, error: null, efforts: 1, at: null }],
  board: async (effort) => {
    boards.push(effort);
    if (effort === atSign.name) return { ...(await fixtureBridge.board(demo.name)), name: atSign.name, session: atSign.name };
    if (effort === "v1.2") return { ...(await fixtureBridge.board(demo.name)), name: "v1.2", session: "v1.2" };
    if (effort === demo.name) return fixtureBridge.board(demo.name);
    throw Object.assign(Error(`no Rex session named ${effort}`), { code: "not_found" });
  },
});

const server = serveBridge(handlers, () => () => {}, undefined, out);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const open = async (path) => {
    boards.length = 0;
    const response = await page.goto(origin + path);
    assert.equal(response.status(), 200, `${path}: the app, not a bare 404`);
    assert.match(response.headers()["content-type"], /^text\/html/, path);
  };
  const snap = async (file) => proof && page.screenshot({ path: join(proof, file) });
  const noActions = async (path) => {
    for (const name of ["Sweep", "Retire", "Burst"])
      assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0, `${path}: no ${name} for a host it is not`);
  };

  // EFT-315: an effort named with a dot, reloaded.
  await open("/local/v1.2");
  await page.getByText("Effort dashboard · Current work toward this outcome.").waitFor();
  await page.getByRole("button", { name: "Sweep", exact: true }).waitFor();
  assert.ok(boards.includes("v1.2"));
  await snap("dotted-name.png");

  // A local session whose name has "@" but names no connection is This Mac's, as the gateway routes it.
  await open("/local/" + encodeURIComponent(atSign.name));
  await page.getByRole("button", { name: "Sweep", exact: true }).waitFor();
  assert.ok(boards.includes(atSign.name));

  // EFT-316: broken percent-encoding: the app's own Page not found, with a way home.
  await open("/local/%E0%A4%A");
  await page.getByRole("heading", { name: "Page not found" }).waitFor();
  await page.getByRole("link", { name: "Go to Home" }).waitFor();
  await snap("bad-encoding.png");

  // EFT-317: This Mac's effort under a host Effort is not connected to.
  await open("/otherhost/" + encodeURIComponent(demo.name));
  await page.getByText("No connection named otherhost").waitFor();
  await noActions("/otherhost");
  assert.ok(!boards.includes(demo.name), "the page never loads This Mac's board");
  await snap("unknown-host.png");

  // A segment no host can have.
  await open("/LOCAL/" + encodeURIComponent(demo.name));
  await page.getByText("No connection named LOCAL").waitFor();
  await noActions("/LOCAL");
  assert.ok(!boards.includes(demo.name));

  // A connected host, with This Mac's effort or block under its name: not that host's, so not found.
  await open("/studio/" + encodeURIComponent(demo.name));
  await page.getByText(`No effort named “${demo.name}”`).waitFor();
  await noActions("/studio");
  assert.ok(!boards.includes(demo.name));
  await snap("host-mismatch.png");
  await open("/local/" + encodeURIComponent(remote.name));
  await page.getByText(`No effort named “${remote.name}”`).waitFor();
  const [block] = (await fixtureBridge.board(demo.name)).blocks;
  await open(`/studio/${encodeURIComponent(remote.name)}/${encodeURIComponent(block.id)}`);
  await page.getByText(`No effort named “${remote.name}”`).waitFor();
  assert.equal(await page.getByRole("textbox").count(), 0, "no composer for This Mac's block under studio");

  // The real links still open: This Mac's effort and a block in it.
  await open("/local/" + encodeURIComponent(demo.name));
  await page.getByRole("button", { name: "Sweep", exact: true }).waitFor();
  await open(`/local/${encodeURIComponent(demo.name)}/${encodeURIComponent(block.id)}`);
  await page.waitForFunction(() => !document.body.innerText.includes("not found"));

  assert.deepEqual(errors, []);
  console.log("host links: ok");
} finally {
  await browser.close();
  server.close();
}
