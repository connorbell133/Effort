// Exercise the production renderer with controllable native boundaries (including delayed and failed opens).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureBridge } from "../../../engine/node/src/shared/fixtureBridge.ts";

const out = fileURLToPath(new URL("../out/renderer", import.meta.url));
const origin = "https://onboarding-fixture.invalid";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const baseBoard = await fixtureBridge.board("Demo");
  const [base] = await fixtureBridge.portfolio();
  const inventory = Promise.withResolvers();
  const panels = Promise.withResolvers();
  let openingA = Promise.withResolvers();
  let recordTyped, retryLegacy, retryLegacyStarted, typedTerminal = "";
  let legacy = false, detachedCodex = false;
  let nextInspection, inspectionStarted, lateRoot = false, terminalOnly = false;
  const registered = new Set(), calls = [];
  const roots = { A: "/first/Notes", B: "/second/Notes" };
  const key = name => JSON.stringify(["local", roots[name]]);
  const block = name => "block:" + name;
  const target = name => ({ host: "local", effort: name, block: block(name) });
  const binding = name => ({ project: key(name), effort: name, block: block(name), kind: name === "A" ? "claude" : "codex", session: "thread-" + name });
  const rows = { A: [], B: [] };
  let loseAcknowledgement = false, holdPanels = false, nextFolder = "A", repair = false, allowBinding = true;
  const selections = name => ({ key: key(name), root: roots[name], host: "local", name: "Notes",
    selected: roots[name] + (name === "A" || lateRoot ? "/child" : ""), known: !legacy && registered.has(name) ? target(name) : null });
  const emit = event => page.evaluate(e => window.fixtureNotify(e), event);
  await page.route("**/*", route => {
    const url = new URL(route.request().url()), path = resolve(out, "." + url.pathname);
    return url.origin === origin && path.startsWith(out + "/") && existsSync(path)
      ? route.fulfill({ path }) : route.fulfill({ status: 404, body: "" });
  });
  await page.exposeFunction("onboard", async (name, ...args) => {
    const [first] = args;
    calls.push([name,...args]);
    if (name === "chooseProjectFolder") return first === "parent" ? { ticket: "parent", path: "/second" } : { ticket: nextFolder, path: roots[nextFolder] };
    if (name === "createProjectFolder") { assert.deepEqual(args, ["parent","Notes"]); return { ticket: "B", path: roots.B }; }
    if (name === "inspectFolder" && first === "B" && nextInspection) {
      inspectionStarted.resolve();
      await nextInspection.promise;
    }
    if (name === "inspectFolder" || name === "inspectProject") return selections(first);
    if (name === "folderProvider" || name === "projectProvider") return { agent: terminalOnly ? "opencode" : first === "A" ? "claude" : "codex", existing: registered.has(first) };
    if (name === "portfolio") {
      await inventory.promise;
      return [...registered].map(n => ({ ...base, name: n, session: n, host: "local", projectName: "Notes", projectKey: key(n),
        isProjectLead: true, orchestrator: block(n), live: true, archived: null }));
    }
    if (name === "openFolder" || name === "openProjectLead") {
      if (first === "A") await openingA.promise;
      if (legacy && first === "B") {
        if (!retryLegacy) throw Error("Effort project lead: " + JSON.stringify({ code: "harness_sign_in",
          agent: "codex", message: "Sign in to the saved account.", savedLead: { effort: "B", block: block("B") } }));
        retryLegacyStarted.resolve();
        await retryLegacy.promise;
      }
      if (first === "B" && !repair) throw Error('Effort project lead: {"code":"harness_sign_in","agent":"codex","message":"Sign in and retry."}');
      const existing = registered.has(first);
      registered.add(first);
      return { name: first, session: first, host: "local", orchestrator: block(first), terminalOnly, disposition: existing ? "reused" : "created" };
    }
    if (name === "which") return { claude: { path: "/installed/claude", version: "fixture" } };
    if (name === "leadBinding") {
      if (terminalOnly || !allowBinding) return null;
      return detachedCodex && first === "B" ? { detached: { ...binding(first), terminal: true } } : binding(first);
    }
    if (name === "board" && holdPanels) await panels.promise;
    if (name === "board") return { ...baseBoard, ...target(first), name: first, session: first, orchestrator: block(first),
      leadProject: key(first), blocks: [{ ...baseBoard.blocks[0], id: block(first), role: "orchestrator", name: "Orchestrator",
        transcript: terminalOnly ? null : "/fixture/log", harness: terminalOnly ? "opencode" : binding(first).kind, state: "idle" }], workSources: { github: "unavailable", linear: "disconnected" }, tickets: [], prs: [], inbox: [] };
    if (name === "capture" && (terminalOnly || detachedCodex)) {
      assert.equal(first, block("B"));
      return (terminalOnly ? "OpenCode terminal prompt" : "Codex terminal prompt") + (typedTerminal ? "\n" + typedTerminal : "");
    }
    if (name === "transcriptSlice" && terminalOnly) return { log: "no-transcript", rev: 0, total: 0, start: 0, messages: [], changed: [] };
    if (name === "transcriptSlice") {
      const n = first.slice(6), messages = rows[n];
      return { log: "log-" + n, rev: messages.length, binding: { kind: binding(n).kind, session: "thread-" + n, block: first },
        total: messages.length, start: 0, messages, changed: [] };
    }
    if (name === "send") {
      const [n, recipient, text, address] = args;
      assert.equal(recipient, block(n));
      if (terminalOnly || detachedCodex) {
        const terminal = terminalOnly ? { project: key("B"), effort: "B", block: "block:B", kind: "opencode" } :
          { ...binding("B"), terminal: true };
        assert.deepEqual([n, recipient, address], ["B", "block:B", terminal]);
        typedTerminal = text;
        return;
      }
      assert.deepEqual(address, binding(n));
      if (loseAcknowledgement) throw Error("native acknowledgement lost");
      const record = () => rows[n].push({ id: n + "-user", role: "user", text, at: null }, { id: n + "-assistant", role: "assistant", text: "Reply in " + n, at: null });
      if (n === "A") recordTyped = record; else record();
      return;
    }
    return fixtureBridge[name]?.(...args);
  });
  await page.addInitScript(methods => {
    const listeners = new Set();
    window.rexEffort = Object.fromEntries(methods.map(name => [name, (...args) => window.onboard(name, ...args)]));
    window.rexEffort.onChange = cb => { listeners.add(cb); return () => listeners.delete(cb); };
    window.fixtureNotify = event => listeners.forEach(cb => cb(event));
    window.desktopBridge = { platform: "darwin", setBadgeCount: async () => {},
      ...Object.fromEntries(["chooseProjectFolder","createProjectFolder","inspectFolder","folderProvider","openFolder","addProject"]
        .map(name => [name,(...args) => window.onboard(name,...args)])) };
  }, [...Object.keys(fixtureBridge), "inspectProject","projectProvider","openProjectLead","leadBinding","which"]);
  await page.goto(origin + "/index.html");
  const button = name => page.getByRole("button", { name, exact: true });
  const editor = page.getByTestId("composer-editor");
  const send = button("Send message");
  await button("Open existing folder").click();
  const dialog = page.getByRole("dialog");
  assert.match(await dialog.innerText(), /first\/Notes\/child/);
  assert.equal(calls.some(c => c[0] === "openFolder"), false);
  await dialog.getByRole("button", { name: "Open owning project" }).click();
  await editor.fill("draft A");
  assert.ok(await send.isDisabled());
  await page.waitForFunction(() => document.body.innerText.includes("Connecting claude to Rex"));
  await page.goBack();
  nextFolder = "B";
  await button("Start in an empty folder").click();
  await button("Choose parent for new folder…").click();
  await page.getByLabel("Folder name", { exact: true }).fill("Notes");
  await page.getByRole("dialog").getByText("/second/Notes", { exact: true }).waitFor();
  await button("Create folder and open").click();
  await editor.fill("draft B");
  await button("Retry").waitFor();
  assert.equal(calls.filter(c => c[0] === "chooseProjectFolder").length, 2);
  openingA.resolve(); inventory.resolve();
  repair = true;
  await button("Retry").click();
  await page.waitForURL(/#\/local\/B\/block/);
  assert.equal(await editor.inputValue(), "draft B");
  await send.click();
  await page.getByText("Reply in B", { exact: true }).waitFor();
  const metrics = await page.evaluate(() => performance.getEntriesByType("mark").filter(e => e.name.startsWith("effort.project.")).map(e => [e.name,e.detail]));
  assert.ok(metrics.some(([n]) => n === "effort.project.assistant-reply"));
  assert.ok(metrics.every(([, details]) => Object.keys(details).join() === "attempt" && typeof details.attempt === "number"));
  await editor.fill("B retained");
  await page.goBack();
  const projects = page.getByRole("list", { name: "Projects", exact: true });
  await projects.getByRole("button").filter({ hasText: "/first/Notes" }).click();
  await page.waitForURL(/#\/local\/A\/block/);
  assert.equal(await editor.inputValue(), "draft A");
  assert.equal(await page.getByText("Reply in B", {exact:true}).count(), 0);
  const acceptedCount = () => page.evaluate(() => performance.getEntriesByName("effort.project.message-accepted").length);
  const beforeTyped = await acceptedCount();
  await send.click();
  await page.getByText("Waiting for the recorded message.", { exact: false }).first().waitFor();
  assert.equal(await acceptedCount(), beforeTyped, "Rex accepting typed input is not a provider acknowledgement");
  recordTyped();
  await emit({ block: block("A") });
  await page.getByText("Reply in A", {exact:true}).waitFor();
  assert.equal(await acceptedCount(), beforeTyped + 1);
  await page.goBack();
  await projects.getByRole("button").filter({hasText:"/second/Notes"}).click();
  await page.waitForURL(/#\/local\/B\/block/);
  assert.equal(await editor.inputValue(), "B retained");
  await page.reload();
  await page.getByText("Reply in B", {exact:true}).waitFor();
  assert.equal(await editor.inputValue(), "B retained");
  loseAcknowledgement = true;
  await send.click();
  await page.getByText("Delivery unconfirmed. Your message is saved.", { exact: false }).first().waitFor();
  holdPanels = true;
  await page.reload();
  await button("Check conversation").click();
  assert.equal(await editor.inputValue(), "B retained");
  assert.ok(await send.isDisabled());
  assert.equal(calls.filter(c => c[0] === "send").length, 3);
  rows.B.push({ id: "B-other", role: "user", text: "B retained", at: null });
  await emit({ block: block("B") });
  await button("Check conversation").click();
  await button("Clear saved delivery").waitFor();
  assert.ok(await send.isDisabled(), "an identical independent turn does not resolve unacknowledged delivery");
  await button("Clear saved delivery").click();
  holdPanels = false; panels.resolve();
  allowBinding = false;
  await emit({block: block("B")});
  await page.waitForFunction(() => document.querySelector('[data-chat-composer-form] button[type=submit]')?.disabled);
  assert.deepEqual(calls.filter(c => c[0] === "send").map(c => c.slice(1,4)), [["B","block:B","draft B"], ["A","block:A","draft A"], ["B","block:B","B retained"]]);
  // B is selected from A's mounted shell. A completes during B's native inspection and cannot replace the URL
  // or dismiss B's subsequent owning-root confirmation.
  loseAcknowledgement = false; allowBinding = true; lateRoot = true;
  openingA = Promise.withResolvers();
  nextInspection = Promise.withResolvers(); inspectionStarted = Promise.withResolvers();
  await page.goto(origin + "/index.html#/");
  await projects.getByRole("button").filter({ hasText: "/first/Notes" }).click();
  await page.getByRole("status").filter({ hasText: /^Connecting claude to Rex…$/ }).waitFor();
  nextFolder = "B";
  await page.getByRole("combobox", { name: "Project", exact: true }).click();
  await page.getByRole("option", { name: "Add project…" }).click();
  await inspectionStarted.promise;
  openingA.resolve();
  nextInspection.resolve();
  await dialog.getByText(/second\/Notes\/child/).waitFor();
  assert.ok(page.url().includes("/projects/"));
  terminalOnly = true;
  await dialog.getByRole("button", { name: "Open owning project" }).click();
  await page.getByRole("status").filter({ hasText: /^This Team Lead uses its Rex terminal\.$/ }).waitFor();
  assert.ok(await send.isDisabled());
  await button("Open Team Lead terminal").click();
  await page.waitForURL(/#\/local\/B\/block/);
  // Use browser/mobile capabilities only: no desktop PTY, no transcript and no native binding.
  await page.evaluate(() => { window.fixtureDesktop = window.desktopBridge; delete window.desktopBridge; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/index.html#/");
  await projects.getByRole("button").filter({ hasText: "/second/Notes" }).click();
  await button("Open Team Lead terminal").click();
  const screen = page.getByLabel("Orchestrator screen", { exact: true });
  await screen.getByText("OpenCode terminal prompt").waitFor();
  assert.equal(await send.count(), 0);
  const terminalText = "inspect this project from the OpenCode terminal";
  await page.getByPlaceholder("Type in the Team Lead terminal…").fill(terminalText);
  await button("Type in terminal").click();
  assert.equal(typedTerminal, terminalText);
  await emit({ block: block("B") });
  await screen.getByText(terminalText, { exact: false }).waitFor();
  assert.equal(rows.B.some(m => m.text === terminalText), false);

  // The same picker action in Electron must attach the embedded PTY to B's exact local block.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => {
    window.desktopBridge = window.fixtureDesktop;
    window.desktopBridge.terminal = {
      open: async (_id, target) => { window.terminalTarget = target; return { block: target.block, session: "rex-session:B" }; },
      read: () => new Promise(() => {}),
      close: async () => {},
    };
  });
  await page.goto(origin + "/index.html#/");
  await projects.getByRole("button").filter({ hasText: "/second/Notes" }).click();
  await button("Open Team Lead terminal").click();
  await page.locator('[data-terminal-block="block:B"][data-attached-block="block:B"][data-session="rex-session:B"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.terminalTarget), target("B"));
  await page.evaluate(() => { delete window.desktopBridge.terminal; });
  // A pre-upgrade lead has a real rollout, but no durable adopted block yet. The engine verifies that block
  // before reporting sign-in. Retry must keep history visible until the provider returns the same lead.
  terminalOnly = false; lateRoot = false; legacy = true;
  await page.goto(origin + "/index.html#/");
  await button("Open existing folder").click();
  await button("Sign in to Codex").waitFor();
  await page.getByText("Reply in B", { exact: true }).waitFor();
  assert.equal(await button("Try Claude").count(), 0);
  retryLegacy = Promise.withResolvers(); retryLegacyStarted = Promise.withResolvers();
  await button("Retry").click();
  await retryLegacyStarted.promise;
  await page.getByText("Reply in B", { exact: true }).waitFor();
  assert.ok(await send.isDisabled());
  retryLegacy.resolve();
  await page.waitForURL(/#\/local\/B\/block/);
  await page.getByText("Reply in B", { exact: true }).waitFor();

  // A replacement daemon does not hold the still-running lead's thread. The page can say so immediately.
  await editor.fill("draft during daemon restart");
  legacy = false; detachedCodex = true; typedTerminal = "";
  await page.goto(origin + "/index.html#/");
  await page.evaluate(() => { delete window.desktopBridge; });
  await projects.getByRole("button").filter({ hasText: "/second/Notes" }).click();
  const detachedStatus = page.getByRole("status").filter({ hasText: /Team Lead can’t be reached/ });
  await detachedStatus.waitFor({ timeout: 2000 });
  // A plain status first; the resume steps stay behind "How to reconnect" until asked for.
  assert.match(await detachedStatus.innerText(), /^Team Lead can’t be reached\./);
  assert.doesNotMatch(await detachedStatus.innerText(), /codex resume/);
  await detachedStatus.getByRole("button", { name: "How to reconnect" }).click();
  assert.match(await detachedStatus.innerText(), /The current Codex daemon doesn’t hold this conversation/);
  assert.match(await detachedStatus.innerText(), /codex resume thread-B/);
  await page.getByText("Reply in B", { exact: true }).waitFor();
  assert.equal(await editor.inputValue(), "draft during daemon restart");
  assert.ok(await send.isDisabled());
  // The composer keeps the draft and says why Send is off.
  await page.locator("[data-composer-reason]").getByText("Messages send once the Team Lead reconnects. Your draft is kept.").waitFor();

  await button("Open Team Lead terminal").click();
  await page.waitForURL(/#\/local\/B\/block/);
  await screen.getByText("Codex terminal prompt").waitFor();
  await page.getByPlaceholder("Type in the Team Lead terminal…").fill("explicit terminal input");
  await button("Type in terminal").click();
  assert.equal(typedTerminal, "explicit terminal input");
  await button("Show conversation").click();
  await page.getByText("Reply in B", { exact: true }).waitFor();
  assert.equal(await editor.inputValue(), "draft during daemon restart");
  assert.ok(await send.isDisabled());

  detachedCodex = false;
  await button("Retry connection").click();
  await send.waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-chat-composer-form] button[type=submit]')?.disabled);
  assert.equal(await editor.inputValue(), "draft during daemon restart");
  assert.deepEqual(errors, []);
  console.log("PASS · project onboarding, exact recipients, preserved drafts and history, delivery recovery, and detached Codex terminal and reconnect");
} finally {
  await browser.close();
}
