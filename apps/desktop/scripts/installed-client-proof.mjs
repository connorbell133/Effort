import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { _electron, chromium } from "playwright-core";
import { serveLink } from "../src/main/serve.ts";
import { artifactEvidence } from "./installed-artifact-manifest.mjs";

async function openPort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function invoke(entry, args, fixture, { input, env, trace, prefix, traceCommand }) {
  const [command, ...argv] = trace
    ? traceCommand(join(fixture.dir, prefix), [entry, ...args])
    : [process.execPath, entry, ...args];
  const child = spawn(command, argv, { cwd: fixture.repo, env: { ...fixture.env, ...env } });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", data => { stdout += data; });
  child.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  const deadline = setTimeout(() => child.kill("SIGKILL"), 25_000).unref();
  try {
    const [code, signal] = await once(child, "close");
    assert.equal(signal, null);
    return { code, stdout, stderr };
  } finally { clearTimeout(deadline); }
}

function desktopRequest(page, method, ...args) {
  return page.evaluate(([method, args]) => window.rexEffort[method](...args), [method, args]);
}

function boardIdentity(board) {
  return {
    name: board.name,
    host: board.host,
    session: board.session,
    blocks: board.blocks.map(block => block.id).sort(),
    queue: (board.queue ?? []).map(row => row.name).sort(),
  };
}

function durations(samples) {
  return Object.fromEntries(Object.keys(samples[0]).map(key => {
    const values = samples.map(row => row[key]).sort((a, b) => a - b);
    const percentile = p => Math.round(values[Math.ceil(p * values.length) - 1]);
    return [key, { n: values.length, medianMs: percentile(0.5), p95Ms: percentile(0.95) }];
  }));
}

export async function installedClientProof(layout, kit, options) {
  const results = [];
  for (let i = 0; i < options.samples; i++)
    results.push(await kit.withFixture(fixture => runCycle(layout, fixture, kit, options)));
  return { mode: layout.mode, artifacts: artifactEvidence(layout), durations: durations(results.map(row => row.timing)), samples: results };
}

async function runCycle(layout, fixture, kit, options) {
  const { effort, task, eventual, request, burstArgs, post, observeSubmit, traceCommand,
    tracedCli, tracedExecutables, stop, waitForFixtureBoard, burstRequestKey } = kit;
  const { artifacts } = layout;
  const socket = join(fixture.env.REX_EFFORT_STATE, "serve.sock");
  const paths = { ...fixture.env, REX_EFFORT_ENGINE_SOCKET: socket, REX_EFFORT_WEB_ROOT: dirname(artifacts.web.entry) };
  const [browserPort, desktopPort] = await Promise.all([openPort(), openPort()]);
  const url = "http://127.0.0.1:" + browserPort;
  const fixtureIds = fixture.ids;
  const probe = serveLink({
    start: () => createConnection(socket), engine: "typescript", onState() {}, onEvent() {}, retryMs: 40, timeoutMs: 2000,
  });
  const ping = () => probe.request("ping");
  const lookup = requestId => probe.requestEngine("operation.lookup", { effort, requestId });
  const ownerStart = () => fixture.start([artifacts.engine.entry, "serve", "--daemon"], false, "installed-engine");
  let owner, app, browser, gateway;

  const startGateway = async (engineSocket = socket) => {
    const args = layout.mode === "isolated"
      ? [artifacts.gateway.entry, "--socket", engineSocket, "--port", String(browserPort), "--web-root", dirname(artifacts.web.entry)]
      : [artifacts.gateway.entry, "serve", "--http"];
    gateway = fixture.start(args, false, "installed-gateway", { ...paths, REX_EFFORT_HTTP_PORT: String(browserPort) });
    await eventual(async () => {
      if (gateway.child.exitCode !== null || gateway.child.signalCode !== null) {
        const error = gateway.stderr().trim().replaceAll(fixture.dir, "<fixture>");
        throw Error("The installed gateway exited before becoming ready. " + error);
      }
      if (engineSocket === socket) return (await post(url, "board", effort).catch(() => null))?.status === 200;
      return (await fetch(url + "/bridge/info").catch(() => null))?.ok;
    }, "the installed gateway becomes ready");
  };
  const startDesktop = async () => {
    let executablePath = artifacts.desktop.entry;
    if (options.trace) {
      executablePath = join(fixture.dir, "trace-native");
      const quote = arg => "'" + arg.replaceAll("'", "'\\''") + "'";
      const command = traceCommand(join(fixture.dir, "installed-desktop"), [], true, artifacts.desktop.entry);
      writeFileSync(executablePath, "#!/bin/sh\nexec " + command.map(quote).join(" ") + ' "$@"\n', { mode: 0o700 });
    }
    app = await _electron.launch({ executablePath, args: ["--disable-gpu"], cwd: fixture.repo, env: {
      ...paths, DISPLAY: process.env.DISPLAY ?? "", XAUTHORITY: process.env.XAUTHORITY ?? "",
      REX_EFFORT_USER_DATA: join(fixture.dir, "desktop-profile"), REX_EFFORT_HTTP_PORT: String(desktopPort),
    } });
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    const page = await app.firstWindow();
    assert.equal(new URL(page.url()).protocol, "file:");
    await page.waitForFunction(() => typeof window.rexEffort?.burst === "function");
    await page.evaluate(name => { window.location.hash = "/local/" + encodeURIComponent(name) + "/"; }, effort);
    return page;
  };
  const startBrowser = async () => {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
    const context = await browser.newContext({ reducedMotion: "reduce" });
    await context.addInitScript(() => {
      const Source = window.EventSource;
      window.EventSource = class extends Source {
        set onmessage(callback) {
          super.onmessage = callback;
          window.applyFixtureBoardEvent = event => callback({ data: JSON.stringify(event) });
        }
      };
    });
    await context.route("**/*", route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.goto(url + "/local/" + encodeURIComponent(effort) + "/");
    return page;
  };
  const cli = (args, more) => invoke(artifacts.cli.entry, args, fixture, {
    ...more, env: { ...paths, ...more.env }, trace: options.trace, traceCommand,
  });
  const visible = (page, name) => page.getByRole("main").getByRole("link", { name, exact: true }).waitFor();
  const dialog = page => page.getByRole("dialog", { name: "Start a burst" });
  const fill = async (page, name) => {
    await page.getByRole("button", { name: "Burst", exact: true }).click();
    await dialog(page).getByLabel("Task", { exact: true }).fill(task);
    await dialog(page).getByLabel("Name", { exact: true }).fill(name);
  };
  const submit = page => dialog(page).getByRole("button", { name: "Start burst", exact: true }).click();
  const launch = async (page, name) => {
    await visible(page, "Predecessor");
    await fill(page, name);
    await observeSubmit(page, "Burst started", "repo/" + name + " " + fixtureIds[name], '[data-slot="settings-row"] a', name);
    await submit(page);
    await page.waitForFunction(() => window.burstTiming.toastMs !== undefined && window.burstTiming.rowMs !== undefined);
    return page.evaluate(() => window.burstTiming);
  };
  const closeClients = async () => {
    if (app) { await app.close(); app = undefined; }
    if (browser) { await browser.close(); browser = undefined; }
    if (gateway) { await stop(gateway); gateway = undefined; }
  };

  try {
    if (options.recovery) writeFileSync(join(fixture.dir, "rex-link-control"), "");
    owner = ownerStart();
    probe.start();
    await waitForFixtureBoard(socket, fixtureIds.Predecessor);
    await eventual(probe.up, "the shared owner");
    const originalPid = (await ping()).pid;
    assert.equal(originalPid, owner.child.pid);

    await startGateway();
    let desktop = await startDesktop();
    let web = await startBrowser();
    const cold = await launch(desktop, "Cold");
    const warm = await launch(web, "Warm");

    const queueAt = performance.now();
    const queued = await cli(burstArgs(effort, request("Queued", { after: fixtureIds.Predecessor })), { prefix: "installed-queue" });
    const queuedCommandMs = performance.now() - queueAt;
    assert.deepEqual([queued.code, queued.stderr, queued.stdout.trim()],
      [0, "", "queued Queued after Predecessor: it starts in its checkout once rex-effort accept Predecessor"]);
    await web.locator('[data-checkout-plan="queued"]').getByText("Queued", { exact: true }).waitFor();
    const queuedVisibleMs = performance.now() - queueAt;

    const state = fixture.state();
    const queuedId = state.queue.find(row => row.name === "Queued").request_id;
    const ids = [state.spawned[fixtureIds.Cold].request_id, state.spawned[fixtureIds.Warm].request_id, queuedId];
    assert.equal(new Set(ids).size, 3);
    assert.ok(ids.every(id => typeof id === "string" && id.length > 0));
    assert.deepEqual(await Promise.all(ids.map(async id => (await lookup(id))?.result.phase)), ["started", "started", "queued"]);
    await eventual(async () => {
      const [native, browser] = await Promise.all([desktopRequest(desktop, "board", effort), post(url, "board", effort)]);
      if (browser.status !== 200 || !native?.blocks || !browser.body.blocks) return false;
      const local = boardIdentity(native), remote = boardIdentity(browser.body);
      const expected = [fixtureIds.Cold, fixtureIds.Warm];
      return expected.every(id => local.blocks.includes(id) && remote.blocks.includes(id))
        && local.queue.includes("Queued") && JSON.stringify(local) === JSON.stringify(remote);
    }, "matching native and browser Boards including the CLI queue entry");

    let connectedProcesses = null;
    if (options.trace) {
      const desktopCli = tracedCli(fixture.dir, "installed-desktop");
      const gatewayCli = tracedCli(fixture.dir, "installed-gateway");
      const startsBurst = args => args[0] === "burst" || args[2] === "burst";
      assert.equal([...desktopCli, ...gatewayCli].filter(startsBurst).length, 0);
      const relays = tracedCli(fixture.dir, "installed-desktop", "rex-effort-engine");
      assert.equal([...relays, ...desktopCli].filter(args => args[0] === "serve" && args.includes("--connect")).length, 1);
      const tracedProcesses = prefix => tracedExecutables(fixture.dir, prefix, true).length;
      connectedProcesses = {
        desktopPublicCli: desktopCli.length, gatewayPublicCli: gatewayCli.length,
        desktopPrivateRelays: relays.filter(args => args.includes("--connect")).length,
        firstExecutions: {
          engine: tracedProcesses("installed-engine"),
          desktop: tracedProcesses("installed-desktop"),
          gateway: tracedProcesses("installed-gateway"),
          queuedCli: tracedProcesses("installed-queue"),
        },
      };
    }

    const hook = await cli(["-e", effort, "transcript"], {
      prefix: "installed-hook", env: { REX_BLOCK: fixtureIds.Predecessor },
      input: JSON.stringify({ session_id: "installed-fixture-transcript" }),
    });
    assert.deepEqual([hook.code, hook.stdout, hook.stderr], [0, "", ""]);
    assert.equal(fixture.state().transcripts?.[fixtureIds.Predecessor]?.session_id, "installed-fixture-transcript");

    const report = {
      timing: { coldVisibleMs: cold.rowMs, coldConfirmationMs: cold.toastMs, warmVisibleMs: warm.rowMs,
        warmConfirmationMs: warm.toastMs, queuedVisibleMs, queuedCommandMs },
      receipts: { started: 2, queued: 1 },
      exitCodes: { queued: queued.code, hook: hook.code },
      connectedProcesses,
    };
    if (!options.recovery) return report;

    const board = (await post(url, "board", effort)).body;
    assert.ok(board.revision.sequence > 0);
    const stale = { ...board, blocks: [], revision: { ...board.revision, sequence: board.revision.sequence - 1 } };
    await web.waitForFunction(() => typeof window.applyFixtureBoardEvent === "function");
    await web.evaluate(home => window.applyFixtureBoardEvent({ patch: { effort: home.name, home, revision: home.revision } }), stale);
    await web.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await web.getByRole("main").getByRole("link", { name: "Warm", exact: true }).isVisible());

    const dirty = join(fixture.trees, "predecessor", "draft.fixture");
    writeFileSync(dirty, "uncommitted fixture work\n");
    await closeClients();
    assert.equal((await ping()).pid, originalPid, "the owner survives all client exits");
    const baseline = await probe.requestEngine("board", { effort });
    const blocks = fixture.blocks();
    blocks[fixtureIds.Predecessor].status.records[0].state = "idle";
    const blocksFile = join(fixture.dir, "blocks.json");
    writeFileSync(blocksFile + ".new", JSON.stringify(blocks));
    renameSync(blocksFile + ".new", blocksFile);
    const { sid } = JSON.parse(readFileSync(join(fixture.dir, "rex.json"), "utf8"));
    appendFileSync(join(fixture.dir, "events.jsonl"),
      JSON.stringify({ event: "session_view_changed", session: sid, block: fixtureIds.Predecessor }) + "\n");
    await eventual(async () => {
      const next = await probe.requestEngine("board", { effort });
      return next.revision.sequence > baseline.revision.sequence
        && next.blocks.some(block => block.id === fixtureIds.Predecessor && block.state === "idle");
    }, "the engine keeps observing Rex with all applications closed");
    assert.equal((await lookup(queuedId)).result.phase, "queued");
    await startGateway();
    desktop = await startDesktop();
    web = await startBrowser();
    await visible(desktop, "Cold");
    await visible(web, "Warm");

    const config = join(fixture.env.REX_EFFORT_HOME, "efforts", effort + ".json");
    const allowed = JSON.parse(readFileSync(config, "utf8"));
    const setProtected = protectedPaths => {
      allowed.burst.checkout_policy = { protected: protectedPaths };
      writeFileSync(config + ".next", JSON.stringify(allowed));
      renameSync(config + ".next", config);
    };
    setProtected([]);
    const denied = request("Denied", { dir: fixture.repo, requestId: "installed-approval-changed" });
    const preflight = await post(url, "burstCheck", effort, { profile: denied.profile, dir: denied.dir });
    assert.equal(preflight.status, 200);
    assert.ok(preflight.body.layout && preflight.body.layout.refused === null);
    setProtected(["main"]);
    const rejected = await post(url, "burst", effort, denied);
    assert.equal(rejected.body.phase, "failed");
    assert.match(rejected.body.message, /protected/);
    assert.equal((await lookup(denied.requestId)).result.phase, "failed");

    const deniedCli = await cli(burstArgs(effort, denied), { prefix: "installed-denied" });
    assert.deepEqual([deniedCli.code, deniedCli.stdout], [1, ""]);
    assert.match(deniedCli.stderr, /protected/);
    const failed = await cli(burstArgs(effort, request("Failed")), { prefix: "installed-failed" });
    assert.deepEqual([failed.code, failed.stdout], [1, ""]);
    assert.match(failed.stderr, /exited right after starting/);

    const launches = url + "/bridge/burst";
    let reply;
    await web.route(launches, route => {
      reply = post(url, "burst", ...route.request().postDataJSON());
      return route.abort();
    });
    await fill(web, "Lost");
    const [sent] = await Promise.all([web.waitForRequest(launches), submit(web)]);
    const requestId = sent.postDataJSON()[1].requestId;
    const lost = await eventual(() => reply, "the forwarded burst reply");
    assert.equal(lost.body.phase, "uncertain");
    await web.reload();
    const pending = web.getByRole("region", { name: "Pending burst request" });
    await pending.getByRole("status").filter({ hasText: requestId }).waitFor();
    assert.equal(await web.evaluate(key => localStorage.getItem(key), burstRequestKey(effort)), requestId);

    const pidFile = join(fixture.dir, "rex-link.pid");
    const rexPid = await eventual(() => existsSync(pidFile) && Number(readFileSync(pidFile, "utf8")), "the scripted Rex link PID");
    assert.ok(Number.isSafeInteger(rexPid) && rexPid > 0);
    writeFileSync(join(fixture.dir, "rex-link-offline"), "");
    process.kill(rexPid, "SIGTERM");
    await eventual(() => probe.ready("operation.lookup") && !probe.up(), "the live engine with Rex disconnected");
    assert.equal((await desktopRequest(desktop, "operationLookup", effort, requestId)).result.phase, "uncertain");
    const recovered = await post(url, "operationLookup", effort, requestId);
    assert.equal(recovered.body.result.phase, "uncertain");

    // Closing the desktop first gives the fixture, rather than its relay, authority to start the replacement.
    await app.close();
    app = undefined;
    await stop(owner);
    rmSync(join(fixture.dir, "rex-link-offline"));
    owner = ownerStart();
    await waitForFixtureBoard(socket, fixtureIds.Predecessor);
    await eventual(async () => probe.up() && (await ping().catch(() => null))?.pid === owner.child.pid, "the restarted engine");
    assert.notEqual(owner.child.pid, originalPid);
    assert.equal(readFileSync(dirty, "utf8"), "uncommitted fixture work\n");
    assert.equal(fixture.state().transcripts?.[fixtureIds.Predecessor]?.session_id, "installed-fixture-transcript");
    assert.equal((await lookup(requestId)).result.phase, "uncertain");
    assert.equal((await lookup(queuedId)).result.phase, "queued");
    desktop = await startDesktop();
    await eventual(async () => (await desktopRequest(desktop, "operationLookup", effort, ids[0]).catch(() => null))?.result.block === fixtureIds.Cold,
      "the native client recovering the original receipt after engine restart");
    const events = readFileSync(join(fixture.dir, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    for (const id of [fixtureIds.Cold, fixtureIds.Warm, fixtureIds.Lost])
      assert.equal(events.filter(event => event.event === "block_created" && event.block === id).length, 1);

    let incompatibleRefused = null;
    if (layout.mode === "isolated") {
      await closeClients();
      incompatibleRefused = await incompatibleOwnerProof(fixture.dir, url, startGateway, () => stop(gateway), post, effort, request, eventual);
      gateway = undefined;
    }
    return {
      ...report, incompatibleRefused, continuedObservingAfterClientsQuit: true, receipts: { ...report.receipts, denied: 1, uncertain: 1 },
      exitCodes: { ...report.exitCodes, denied: deniedCli.code, failed: failed.code }, ownerSurvivedClients: true, ownerRestarted: true,
      staleBoardIgnored: true, originalRequestAfterReload: true, lookupWithRexDown: true, duplicateCreations: 0,
    };
  } finally {
    probe.stop();
    await closeClients();
    if (owner) await stop(owner);
  }
}

async function incompatibleOwnerProof(dir, url, startGateway, stopGateway, post, effort, request, eventual) {
  const socket = join(dir, "incompatible.sock");
  let probes = 0;
  let dispatched = 0;
  const clients = new Set();
  const server = createServer(peer => {
    clients.add(peer);
    peer.once("close", () => clients.delete(peer));
    peer.write(JSON.stringify({ engine: "typescript", link: "up" }) + "\n");
    createInterface({ input: peer }).on("line", line => {
      const { id, op } = JSON.parse(line);
      if (op === "ping") {
        probes++;
        peer.write(JSON.stringify({ id, result: { runtime: "typescript", protocol: { version: 2, operations: ["burst.create"] } } }) + "\n");
      }
      if (op === "burst.create") dispatched++;
    });
  });
  server.listen(socket);
  await once(server, "listening");
  try {
    await startGateway(socket);
    await eventual(async () => {
      await post(url, "board", effort);
      return probes > 0;
    }, "the gateway negotiates against the incompatible peer");
    const refused = await post(url, "burst", effort, request("Unsupported", { requestId: "installed-incompatible" }));
    assert.equal(refused.body.phase, "failed");
    assert.ok(probes > 0, "the client negotiated the incompatible version");
    assert.equal(dispatched, 0, "the incompatible peer received no launch");
    return true;
  } finally {
    await stopGateway();
    for (const peer of clients) peer.destroy();
    await new Promise(resolve => server.close(resolve));
  }
}
