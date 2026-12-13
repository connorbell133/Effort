import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const out = fileURLToPath(new URL("../out/renderer/", import.meta.url));
const origin = "https://recipient-fixture.invalid";
const base = await fixtureBridge.board("Demo");
const [summary] = await fixtureBridge.portfolio();
const [orchestrator] = base.blocks;
const child = "startup", parent = "project-lead";
const lead = "block:lead", sender = "block:child", worker = "block:worker";
const sent = { action: "send", effort: parent, at: base.at, by: null, block: lead, name: "Orchestrator", text: "Startup report" };
const source = { host: "local", effort: child, block: sender };
const boards = {
  [parent]: { ...base, name: parent, session: "Effort lead", orchestrator: lead,
    blocks: [{ ...orchestrator, id: lead }], actions: [{ ...sent, source }, { ...sent, text: "Earlier incoming", at: "2000-01-01T12:01:00Z" },
      { ...sent, by: lead, text: "Self message", at: "2000-01-01T12:02:00Z" }] },
  [child]: { ...base, name: child, session: "Packaged startup", orchestrator: sender,
    blocks: [{ ...orchestrator, id: sender }], actions: [
      { ...sent, by: sender, source },
      { ...sent, by: sender, effort: child, block: worker, name: "Build worker", text: "Earlier request" },
      { ...sent, by: sender, effort: child, block: "block:missing", name: "Orchestrator", text: "Missing recipient" },
    ] },
};
const rows = Object.values(boards).map(({ name, session, orchestrator }) =>
  ({ ...summary, name, session, orchestrator, projectKey: "project", projectName: "Effort", isProjectLead: name === parent }));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 }, reducedMotion: "reduce" });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const path = resolve(out, "." + url.pathname);
    return url.origin === origin && path.startsWith(out) && existsSync(path)
      ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
  });
  await page.exposeFunction("fixtureCall", (method, args) => {
    if (method === "portfolio") return rows;
    if (method === "board") return boards[args[0]];
    if (method === "archived") return args[0] === child ? [{ ...orchestrator, id: worker, role: "agent", name: "Build worker", closed_at: base.at }] : [];
    if (method === "transcriptSlice") return { log: args[0], rev: 1, total: 1, start: 0, changed: [],
      messages: [{ id: "1", role: "assistant", at: base.at, text: "Conversation for " + args[0] }] };
    return fixtureBridge[method](...args);
  });
  await page.addInitScript(methods => {
    window.rexEffort = Object.fromEntries(methods.map(method => [method, (...args) => window.fixtureCall(method, args)]));
    window.rexEffort.onChange = () => () => {};
    window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {} };
  }, Object.keys(fixtureBridge));
  const url = (effort, block) => origin + "/index.html#/local/" + effort + "/" + encodeURIComponent(block);
  const card = (text, name = "Sent") => page.getByRole("region", { name, exact: true }).filter({ hasText: text });
  const received = card("Startup report", "Received");
  const outgoing = card("Startup report");
  await page.goto(url(parent, lead));
  await card("Self message").getByText("This conversation", { exact: true }).waitFor();
  assert.equal(await card("Self message").getByRole("link").count(), 0);
  const historical = card("Earlier incoming", "Received");
  await historical.getByText("Sender unknown").waitFor();
  assert.equal(await historical.getByRole("link").count(), 0);
  const from = received.getByRole("link", { name: /From.*Orchestrator.*Packaged startup/ });
  await from.waitFor();
  if (process.env.RECIPIENT_PROOF_DIR) await received.screenshot({ path: resolve(process.env.RECIPIENT_PROOF_DIR, "received.png") });
  await from.click();
  await page.getByText("Conversation for " + sender, { exact: true }).waitFor();
  assert.equal(decodeURIComponent(new URL(page.url()).hash), "#/local/" + child + "/" + sender);
  const link = outgoing.getByRole("link", { name: /To.*Team Lead.*Effort lead/ });
  await link.waitFor();
  if (process.env.RECIPIENT_PROOF_DIR) await outgoing.screenshot({ path: resolve(process.env.RECIPIENT_PROOF_DIR, "sent.png") });
  await link.focus();
  await page.keyboard.press("Enter");
  await page.getByText("Conversation for " + lead, { exact: true }).waitFor();
  assert.equal(decodeURIComponent(new URL(page.url()).hash), "#/local/" + parent + "/" + lead);
  await page.goBack();
  const archived = card("Earlier request").getByRole("link", { name: /Build worker/ });
  await archived.click();
  await page.getByText("Conversation for " + worker, { exact: true }).waitFor();
  assert.equal(decodeURIComponent(new URL(page.url()).hash), "#/local/" + child + "/" + worker);
  await page.goBack();
  await card("Missing recipient").getByText("Conversation unavailable", { exact: true }).waitFor();
  assert.equal(await card("Missing recipient").getByRole("link").count(), 0);
} finally {
  await browser.close();
}
