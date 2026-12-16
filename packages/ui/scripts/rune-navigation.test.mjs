// Replay the portable Rune navigation fixture against the current desktop renderer.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { bridgeMethods } from "../src/shared/bridgeMethods.ts";
import { fixtureBridge } from "../src/shared/fixtureBridge.ts";
import { board as sampleBoard } from "../src/shared/fixtures.ts";
import fixture from "../../../tests/fixtures/rune/navigation/worker-navigation.json" with { type: "json" };

const renderer = fileURLToPath(new URL("../../../apps/desktop/out/renderer/", import.meta.url));
const origin = "https://navigation-fixture.invalid";
const qualify = (host, id) => host === "local" ? id : `${id}@${host}`;
const blockId = (host, worker) => qualify(host, `block:${worker}`);
const pathFor = ({ host, session, worker }, known = true) =>
  [host, known ? qualify(host, session) : session, ...(worker === null ? [] : [blockId(known ? host : "local", worker)])]
    .map(encodeURIComponent).join("/");

test("portable worker navigation in the built desktop renderer", async (t) => {
  assert.equal(fixture.version, 1);
  const sessions = structuredClone(fixture.sessions);
  const find = (host, session) => sessions.find((s) => s.host === host && s.id === session);
  const knownHost = (host) => fixture.hosts.some(({ id }) => id === host);
  const checkConnection = (id) => {
    const host = fixture.hosts.find(({ id: host, state }) => state === "unavailable" && id.endsWith(`@${host}`));
    if (host) throw Object.assign(Error(`Host ${host.id} is unreachable`), { code: "host_unreachable" });
  };
  const reads = {
    portfolio: () => sessions.map((s) => ({
      name: qualify(s.host, s.id), host: s.host, session: s.name, effort: s.kind === "effort",
      live: true, problems: [], needs_you: 0, live_bursts: s.workers.length, merge_ready: 0,
      archived: null, last_activity: null, orchestrator: null,
    })),
    hosts: () => fixture.hosts.filter(({ id }) => id !== "local").map(({ id, state }) => ({
      name: id, state: state === "available" ? "up" : "down", url: `https://${id}.invalid`,
      error: state === "available" ? null : "Host is unreachable", version: null, efforts: 0, at: null,
    })),
    board: (name) => {
      checkConnection(name);
      const session = sessions.find((s) => qualify(s.host, s.id) === name);
      if (!session) throw Error(`Host did not return a board for ${name}`);
      const home = sampleBoard(name);
      return {
        ...home, session: session.name, host: session.host,
        blocks: session.workers.map((worker) => ({
          ...sampleBoard("Demo").blocks[0], id: blockId(session.host, worker.id), host: session.host,
          name: worker.name, role: "agent", state: worker.state, prs: [],
        })),
      };
    },
    transcriptSlice: (id, options) => {
      checkConnection(id);
      const worker = sessions.flatMap((s) => s.workers.map((w) => ({ w, id: blockId(s.host, w.id) })))
        .find((b) => b.id === id)?.w;
      if (!worker) throw Error(`Host did not return a transcript for ${id}`);
      const start = options?.log === id ? options.rev : 0;
      return {
        log: id, rev: worker.output.length, total: worker.output.length, start, changed: [],
        messages: worker.output.slice(start).map((text, index) => ({ id: String(start + index), role: "assistant", text })),
      };
    },
    archived: fixtureBridge.archived,
    findFiles: fixtureBridge.findFiles,
    profiles: fixtureBridge.profiles,
    setupStatus: fixtureBridge.setupStatus,
    settings: fixtureBridge.settings,
    handoff: fixtureBridge.handoff,
    notes: fixtureBridge.notes,
    checkoutActions: fixtureBridge.checkoutActions,
    commands: fixtureBridge.commands,
    models: fixtureBridge.models,
    capture: fixtureBridge.capture,
    session: fixtureBridge.session,
    dictation: fixtureBridge.dictation,
    diff: fixtureBridge.diff,
    poll: () => {},
  };
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const index = readFileSync(resolve(renderer, "index.html"), "utf8").replace("<head>", '<head><base href="/">');
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const filename = resolve(renderer, "." + url.pathname);
    if (url.origin !== origin) return route.fulfill({ status: 404 });
    if (route.request().isNavigationRequest()) return route.fulfill({ contentType: "text/html", body: index });
    if (filename.startsWith(resolve(renderer) + sep) && existsSync(filename) && statSync(filename).isFile() && extname(filename) !== ".html")
      return route.fulfill({ path: filename });
    return route.fulfill({ status: 404 });
  });
  const commands = [];
  const transcriptReads = [];
  await context.exposeFunction("fixtureCall", async (name, args) => {
    if (!Object.hasOwn(reads, name)) {
      commands.push({ name, args });
      return { error: `Unexpected bridge call: ${name}` };
    }
    if (name === "transcriptSlice") transcriptReads.push(args[0]);
    try {
      return { value: await reads[name](...args) };
    } catch (error) {
      return { error: error.message, code: error.code };
    }
  });
  const methods = Object.keys(bridgeMethods(() => {}));
  const folders = Object.fromEntries(sessions.map(({ host, id }) => [`${host}:${qualify(host, id)}`, true]));
  await context.addInitScript(({ methods, folders }) => {
    const listeners = new Set();
    window.rexEffort = Object.fromEntries(methods.map((name) => [name, async (...args) => {
      const { value, error, code } = await window.fixtureCall(name, args);
      if (error) throw Object.assign(Error(error), { code });
      return value;
    }]));
    window.rexEffort.onChange = (cb) => (listeners.add(cb), () => listeners.delete(cb));
    window.fixtureChange = (change) => listeners.forEach((cb) => cb(change));
    localStorage.setItem("rex-effort:sidebar:folders-expanded", JSON.stringify(folders));
  }, { methods, folders });

  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const row = ({ host, worker }) => page.locator(`[data-sidebar-row="${blockId(host, worker)}"]`);
  const main = page.getByRole("main");
  const composer = main.getByRole("textbox", { name: /^Message / });
  let divergences = 0;
  for (const { action, expect } of fixture.steps) {
    const before = commands.length;
    const readsBefore = transcriptReads.length;
    switch (action.type) {
      case "open-link":
        await page.goto(`${origin}/${pathFor(action.target, knownHost(action.target.host))}`);
        break;
      case "open-worker-by-keyboard":
        await row(action.target).focus();
        await page.keyboard.press("Enter");
        break;
      case "insert-worker": {
        const { workers } = find(action.host, action.session);
        const before = workers.findIndex((worker) => worker.id === action.before);
        assert.ok(before >= 0);
        workers.splice(before, 0, action.worker);
        await page.evaluate((effort) => window.fixtureChange({ effort }), qualify(action.host, action.session));
        break;
      }
      case "append-output": {
        const { host, session, worker } = action.target;
        find(host, session).workers.find((w) => w.id === worker).output.push(action.text);
        await page.evaluate((block) => window.fixtureChange({ block }), blockId(host, worker));
        break;
      }
      case "edit-draft":
        await composer.fill(action.text);
        break;
      default:
        assert.fail(`Unknown fixture action ${action.type}`);
    }

    if (expect.unresolvedTarget) {
      const { host, session } = expect.unresolvedTarget;
      assert.equal(expect.selection, null);
      await page.waitForURL((url) => decodeURIComponent(url.pathname) === "/" + decodeURIComponent(pathFor(expect.unresolvedTarget, knownHost(host))));
      if (expect.status === "host-unavailable") {
        // Current block route reports a missing effort when the configured host's portfolio row is gone.
        await main.getByText(`No effort named “${qualify(host, session)}”`, { exact: true }).waitFor();
        ++divergences;
      } else {
        assert.equal(expect.status, "host-not-found");
        await main.getByText(`No connection named ${host}`, { exact: true }).waitFor();
      }
      assert.equal(await composer.count(), 0);
      assert.equal(await page.locator("[data-thread-item] [aria-current=page]").count(), 0);
      assert.ok(!transcriptReads.slice(readsBefore).includes(blockId("local", expect.unresolvedTarget.worker)), "no read of the local namesake");
    } else {
      const target = expect.selection;
      await page.waitForURL((url) => decodeURIComponent(url.pathname).replace(/\/$/, "") === "/" + decodeURIComponent(pathFor(target)));
      if (target.worker === null) {
        assert.equal(expect.status, null);
        await main.getByRole("heading", { name: "Dashboard" }).waitFor();
      } else {
        await row(target).and(page.locator("[aria-current=page]")).waitFor();
        assert.equal(expect.status, "working");
        assert.match(await row(target).getAttribute("aria-label"), /, Working(?:,|$)/);
      }
    }

    if (expect.workerOrder) {
      const rows = expect.workerOrder.map((id) => blockId(expect.selection.host, id));
      const group = page.locator(rows.map((id) => `[data-sidebar-row="${id}"]`).join(","));
      await group.nth(rows.length - 1).waitFor();
      assert.deepEqual(await group.evaluateAll((els) => els.map((el) => el.getAttribute("data-sidebar-row"))), rows);
    }
    if (expect.output) {
      const output = main.locator("[data-workspace-area=conversation] [data-thread-find-text]");
      await output.getByText(expect.output.at(-1), { exact: true }).waitFor();
      assert.deepEqual((await output.allTextContents()).map((line) => line.trim()), expect.output);
    }
    if (expect.focus) {
      assert.equal(expect.focus, "selected-worker");
      assert.equal(await row(expect.selection).evaluate((el) => el === document.activeElement), true, "focus stays with the selected worker");
    }
    if (expect.draft !== undefined) {
      const reopensDraft = action.type === "open-worker-by-keyboard" && expect.draft !== "";
      assert.equal(await composer.inputValue(), reopensDraft ? "" : expect.draft);
      if (reopensDraft) ++divergences; // Worker composers have no persistent draft key.
    }
    if (expect.sessionKind) {
      assert.equal(expect.sessionKind, "session");
      await main.getByText("Not an effort: Effort doesn't manage this Rex session.", { exact: true }).waitFor();
      await main.getByRole("button", { name: "Make this an effort", exact: true }).waitFor();
    }
    if (expect.effortActions !== undefined) {
      for (const name of ["Sweep", "Retire"])
        assert.equal(await main.getByRole("button", { name, exact: true }).count(), Number(expect.effortActions));
      const menu = main.getByRole("button", { name: "More actions", exact: true });
      if (await menu.count()) {
        await menu.click();
        await page.getByRole("menu").waitFor();
        assert.equal(await page.getByRole("menuitem", { name: "Archive effort", exact: true }).count(), Number(expect.effortActions));
        await page.keyboard.press("Escape");
      } else {
        assert.equal(expect.effortActions, false);
      }
    }
    assert.deepEqual(commands.slice(before), [], action.type);
    assert.equal(commands.length - before, expect.outboundCommands, action.type);
  }
  assert.deepEqual(pageErrors, []);
  t.diagnostic(`${fixture.steps.length} steps, ${commands.length} mutating bridge calls, ${divergences} current-client divergences`);
});
