import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const out = resolve(process.env.RENDERER_DIR || fileURLToPath(new URL("../out/renderer", import.meta.url)));
const origin = "https://recovery-fixture.invalid";
const [sample] = await fixtureBridge.portfolio();
const lead = { ...sample, projectKey: '["local","/fixture/demo"]', projectName: "Demo project", isProjectLead: true };
const made = { name: lead.name, host: lead.host, orchestrator: lead.orchestrator };
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  let portfolio = [], signedIn = false, codexInstalled = true, adopted = false, rexMissing = false, rexRepaired = false;
  const calls = [];
  const fail = (code, message, agent, installAgent) => {
    throw Error("Error invoking remote method 'desktop:addProject': Error: Effort project lead: " + JSON.stringify({ code, message, agent, installAgent }));
  };
  await page.route("**/*", route => {
    const url = new URL(route.request().url()), path = resolve(out, "." + url.pathname);
    return url.origin === origin && path.startsWith(out + "/") && existsSync(path)
      ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
  });
  await page.exposeFunction("fixture", async (name, args) => {
    calls.push([name, ...args]);
    if (name === "portfolio") {
      if (rexMissing) throw Error("Error invoking remote method 'rexEffort:portfolio': Error: rex-effort portfolio --json: spawnSync rex ENOENT");
      return portfolio;
    }
    if (name === "which") return codexInstalled ? { codex: { path: "/bin/codex", version: "0.174.0" } } : {};
    if (name === "addProject") {
      if (rexMissing) fail("rex_missing", "Install and open Rex, then retry.");
      if (rexRepaired) return made;
      if (args[1] !== "codex") fail("harness_missing", "Install claude", "claude", "claude");
      if (!signedIn) fail("harness_sign_in", "Run codex login, then open the project again.", "codex");
      portfolio = [lead]; return made;
    }
    if (name === "board" && args[0] === "Legacy") {
      const board = await fixtureBridge.board("Demo"), original = board.blocks[0];
      return { ...board, name: "Legacy", session: "Legacy", orchestrator: adopted ? "block:original" : null, blocks: [
        { ...original, id: "block:original", role: adopted ? "orchestrator" : "service", needsLeadCheck: !adopted, harness: "codex" },
        { ...original, id: "block:sibling", name: "Other service", role: "service", transcript: null },
      ] };
    }
    if (name === "openProjectLead") {
      if (!codexInstalled) fail("harness_missing", "Install codex", "codex", "codex");
      if (!signedIn) fail("harness_sign_in", "Run codex login, then open the project again.", "codex");
      if (args[0] === "Legacy") { adopted = true; return { ...made, name: "Legacy", orchestrator: "block:original" }; }
      return made;
    }
    if (name === "transcriptSlice" && args[0] === "block:original") return { log: "original", rev: 1, total: 1, start: 0, changed: [],
      messages: [{ id: "recorded", role: "assistant", text: "Reply on original Codex thread", at: null }] };
    if (name === "openSetupTerminal") return;
    if (name === "archived" && ["Old", "Stopped"].includes(args[0])) return [{ id: "block:old", name: "Orchestrator",
      role: args[0] === "Old" ? "orchestrator" : "agent",
      kind: "codex", cwd: "/fixture/demo", transcript: "/fixture/old.jsonl", closed_at: new Date().toISOString(), prs: [] }];
    if (name === "transcriptSlice" && args[0] === "block:old") return { log: "old", rev: 1, total: 1, start: 0, changed: [],
      messages: [{ id: "archived", role: "assistant", text: "Exact saved lead reply", at: null }] };
    return fixtureBridge[name]?.(...args);
  });
  await page.addInitScript(methods => {
    window.rexEffort = Object.fromEntries(methods.map(name => [name, (...args) => window.fixture(name, args)]));
    window.rexEffort.onChange = () => () => {};
    window.desktopBridge = { platform: "darwin", addProject: (...args) => window.fixture("addProject", args), setBadgeCount: async () => {} };
  }, [...Object.keys(fixtureBridge), "openProjectLead", "which", "archived"]);
  await page.goto(origin + "/index.html");
  await page.getByRole("combobox", { name: "Project", exact: true }).click();
  await page.getByRole("option", { name: "Add project…" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByText("Could not open Team Lead").waitFor();
  assert.doesNotMatch(await dialog.innerText(), /remote method|rex-effort -e/);
  await dialog.getByRole("button", { name: "Open setup" }).click();
  await page.getByText("Global setup on this Mac", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Try Codex" }).click();
  await page.getByRole("button", { name: "Sign in to Codex" }).click();
  assert.ok(calls.some(c => c[0] === "openSetupTerminal" && c[1] === "codex-login"));
  signedIn = true;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await page.waitForURL(/#\/local\/Demo\/block/);
  assert.deepEqual(calls.filter(c => c[0] === "addProject"), [
    ["addProject", false, undefined], ["addProject", true, "codex"], ["addProject", true, "codex"],
  ]);
  console.log("Empty portfolio recovered with the chosen folder, installed alternate, sign-in command and retained retry.");

  signedIn = false;
  await page.goto(origin + "/index.html#/");
  await page.getByRole("list", { name: "Projects" }).getByRole("button").first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByText("Could not open Team Lead").waitFor();
  signedIn = true;
  await dialog.getByRole("button", { name: "Retry", exact: true }).click();
  await page.waitForURL(/#\/local\/Demo\/block/);
  assert.equal(calls.filter(c => c[0] === "openProjectLead" && c[1] === "Demo").length, 2);
  console.log("Known project retried the same lead through the picker.");

  codexInstalled = false;
  await page.goto(origin + "/index.html#/");
  await page.getByRole("list", { name: "Projects" }).getByRole("button").first().click();
  await dialog.getByRole("button", { name: "Open setup" }).click();
  await page.getByRole("button", { name: "Set up Codex", exact: true }).click();
  assert.ok(calls.some(c => c[0] === "openSetupTerminal" && c[1] === "codex-install"));
  assert.equal(await page.getByRole("button", { name: "Try Claude" }).count(), 0);
  codexInstalled = true;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await page.waitForURL(/#\/local\/Demo\/block/);
  console.log("Saved Codex lead opened its own installer with no installed alternate, then retried the same request.");

  signedIn = false;
  portfolio = [...portfolio, { ...lead, name: "Legacy", session: "Legacy", orchestrator: null }];
  await page.goto(origin + "/index.html#/local/Legacy/block%3Asibling");
  await page.reload();
  await page.getByText("Other service", { exact: true }).first().waitFor();
  assert.equal(await page.getByRole("button", { name: "Check Team Lead" }).count(), 0);
  await page.goto(origin + "/index.html#/local/Legacy/block%3Aoriginal");
  await page.reload();
  await page.getByText("Reply on original Codex thread").waitFor();
  assert.equal(await page.locator('[contenteditable="true"]').count(), 0);
  await page.getByRole("button", { name: "Check Team Lead" }).click();
  await dialog.getByRole("button", { name: "Sign in to Codex" }).click();
  signedIn = true;
  await dialog.getByRole("button", { name: "Retry" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Check Team Lead" }).waitFor({ state: "hidden" });
  assert.match(decodeURIComponent(page.url()), /Legacy\/block:original$/);
  await page.getByText("Reply on original Codex thread").waitFor();
  assert.equal(calls.filter(c => c[0] === "openProjectLead" && c[1] === "Legacy").length, 2);
  console.log("Restored original lead retained its own reply through sign-in and same-block retry. Sibling had no recovery action.");

  portfolio = [...portfolio, ...["Old", "Stopped"].map(name => ({
    ...lead, name, session: name, archived: name === "Old" ? new Date().toISOString() : null, live: false, orchestrator: null,
  }))];
  await page.goto(origin + "/index.html#/local/Old/block%3Aold");
  await page.reload();
  await page.getByText("Exact saved lead reply", { exact: true }).waitFor();
  signedIn = false;
  await page.getByRole("button", { name: "Open current Team Lead" }).click();
  await dialog.getByRole("button", { name: "Sign in to Codex" }).waitFor();
  assert.match(decodeURIComponent(page.url()), /Old\/block:old$/);
  signedIn = true;
  await dialog.getByRole("button", { name: "Retry" }).click();
  await page.waitForURL(/#\/local\/Demo\/block/);
  assert.ok(calls.some(c => c[0] === "openProjectLead" && c[1] === "Old" && c[2] === "local"));
  assert.deepEqual(errors, []);
  console.log("Archived lead kept its exact read-only reply and opened the current lead from the old effort.");

  await page.goto(origin + "/index.html#/local/Stopped/block%3Aold");
  await page.reload();
  await page.getByText("Exact saved lead reply", { exact: true }).waitFor();
  assert.equal(await page.locator('[contenteditable="true"]').count(), 0);
  await page.getByRole("button", { name: "Open current Team Lead" }).click();
  await page.waitForURL(/#\/local\/Demo\/block/);
  assert.ok(calls.some(c => c[0] === "openProjectLead" && c[1] === "Stopped" && c[2] === "local"));
  console.log("Stopped project offered its current lead from read-only history with the legacy agent role.");

  rexMissing = true;
  await page.goto(origin + "/index.html#/");
  await page.reload();
  await page.getByText("Could not list efforts", { exact: true }).waitFor();
  const expectCleanPortfolio = async () => {
    const content = await page.locator("body").innerText();
    assert.match(content, /Install and open Rex, then retry to load your projects/);
    assert.doesNotMatch(content, /spawnSync|remote method|ENOENT|rex-effort portfolio/);
  };
  await expectCleanPortfolio();
  await page.getByRole("combobox", { name: "Project", exact: true }).click();
  await page.getByRole("option", { name: "Add project…" }).click();
  await dialog.getByRole("button", { name: "Open setup" }).click();
  await page.getByText("Global setup on this Mac", { exact: true }).waitFor();
  await expectCleanPortfolio();
  rexMissing = false;
  rexRepaired = true;
  await page.getByRole("dialog").getByRole("button", { name: "Retry", exact: true }).click();
  await page.waitForURL(/#\/local\/Demo\/block/);
  await page.getByText("Could not list efforts", { exact: true }).waitFor({ state: "hidden" });
  console.log("Missing Rex showed setup guidance in the picker and sidebar. Portfolio retry cleared it after repair.");
} finally {
  await browser.close();
}
