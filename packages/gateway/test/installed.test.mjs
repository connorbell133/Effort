import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const webSource = process.env.EFFORT_TEST_WEB_STAGE_ROOT ?? root;
const { chromium } = createRequire(join(webSource, "apps/web/package.json"))("playwright-core");
const node = process.execPath;

async function until(ready, description) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = await ready();
    if (result) return result;
    await delay(50);
  }
  throw Error("Timed out: " + description);
}

function child(cwd, env, entry, ...args) {
  const process = spawn(node, [entry, ...args], { cwd, env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  process.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  return { process, exit: once(process, "close"), stderr: () => stderr };
}

async function stop(service) {
  if (service.process.exitCode === null && service.process.signalCode === null) service.process.kill();
  const kill = setTimeout(() => service.process.kill("SIGKILL"), 3000).unref();
  try { return await service.exit; } finally { clearTimeout(kill); }
}

async function faultProxy(target) {
  let available = true;
  let dropId;
  let older = false;
  let deliveries = 0;
  let burstPosts = 0;
  const streams = new Set();
  const controlled = createServer(async (request, response) => {
    if (!available) {
      response.writeHead(503);
      response.end();
      return;
    }
    const controller = new AbortController();
    response.once("close", () => controller.abort());
    try {
      const data = [];
      for await (const bytes of request) data.push(bytes);
      const body = data.length ? Buffer.concat(data) : undefined;
      const headers = Object.fromEntries(["authorization", "x-effort-via", "content-type"].flatMap(name =>
        request.headers[name] === undefined ? [] : [[name, request.headers[name]]]));
      headers["accept-encoding"] = "identity";
      const upstream = await fetch(new URL(request.url, target), {
        method: request.method, headers, body, signal: controller.signal,
      });
      if (request.url === "/bridge/burst") burstPosts++;
      if (request.url === "/bridge/info" && older) {
        const info = await upstream.json();
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ...info, version: "0.0.0", methods: info.methods.filter(method => method !== "burst") }));
        return;
      }
      if (request.url === "/bridge/burst" && JSON.parse(body)[1]?.requestId === dropId) {
        assert.equal(upstream.status, 200, await upstream.clone().text());
        const result = await upstream.json();
        assert.equal(result.phase, "queued");
        deliveries++;
        response.destroy();
        return;
      }
      response.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json" });
      if (request.url === "/bridge/events") streams.add(response);
      for await (const bytes of upstream.body ?? []) response.write(bytes);
      response.end();
    } catch {
      if (!response.destroyed) response.destroy();
    } finally {
      streams.delete(response);
    }
  });
  controlled.listen(0, "127.0.0.1");
  await once(controlled, "listening");
  return {
    url: "http://127.0.0.1:" + controlled.address().port,
    cutReply(requestId) { dropId = requestId; },
    deliveries: () => deliveries,
    burstPosts: () => burstPosts,
    inject(patch) { streams.forEach(stream => stream.write("data: " + JSON.stringify({ patch }) + "\n\n")); },
    pause() { available = false; streams.forEach(stream => stream.destroy()); },
    resume({ legacy = false } = {}) { older = legacy; available = true; },
    async stop() {
      const closed = once(controlled, "close");
      controlled.close();
      controlled.closeAllConnections();
      await closed;
    },
  };
}

test("installed gateways preserve browser permissions and remote recovery across independent engine hosts", { timeout: 140_000 }, async () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "effort-installed-gateway-")));
  const engine = join(temp, "host"), gateway = join(temp, "gateway"), web = join(temp, "web");
  const tarballs = join(temp, "tarballs"), bin = join(temp, "bin"), repo = join(temp, "repo");
  const peerInstall = join(temp, "peer-gateway");
  const home = join(temp, "home"), state = join(temp, "state"), worktrees = join(temp, "worktrees");
  const socket = join(state, "serve.sock");
  const effort = "Baseline", lead = "block:lead", predecessor = "block:predecessor", sid = "session:fixture";
  const archived = "block:retired", archivedText = "Saved terminal line.";
  const archivedFile = join(state, effort, "retired.scrollback");
  const localTranscript = join(state, effort, "retired.jsonl");
  const transcriptLine = text => JSON.stringify({ uuid: "fixture-message", type: "user", message: { content: text } }) + "\n";
  const env = {
    ...process.env,
    PATH: bin + delimiter + process.env.PATH, HOME: home, TMPDIR: temp, SHELL: "/bin/sh",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(temp, "gitconfig"),
    REX_EFFORT_HOME: home, REX_EFFORT_STATE: state, EFFORT_BURST_FIXTURE: temp,
    REX_EFFORT_BRIDGE_PASSWORD: "", ELECTRON_RUN_AS_NODE: "",
  };
  const isolatedExec = (command, args, cwd, environment = env, timeout) =>
    execFileSync(command, args, { cwd, env: environment, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout });

  let daemon, remoteDaemon, server, peer, controlled, browser, client;
  try {
    for (const directory of [gateway, peerInstall, tarballs, bin, repo, join(home, "efforts"), state, worktrees]) mkdirSync(directory, { recursive: true });
    cpSync(process.env.EFFORT_TEST_ENGINE_ARTIFACT ?? join(root, "engine/node/dist"), engine, { recursive: true });
    cpSync(join(webSource, "apps/web/dist"), web, { recursive: true });
    assert.ok(existsSync(join(engine, "engine-artifact.json")));
    assert.ok(existsSync(join(web, "index.html")));

    const gatewaySource = process.env.EFFORT_TEST_GATEWAY_SOURCE ?? join(root, "packages/gateway");
    const hostRelease = JSON.parse(readFileSync(join(gatewaySource, "package.json"), "utf8")).effortHostRelease;
    const pack = (cwd, packEnv = env) => {
      const info = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
      isolatedExec("npm", ["pack", "--pack-destination", tarballs], cwd, packEnv);
      return join(tarballs, info.name.replace(/^@/, "").replace("/", "-") + "-" + info.version + ".tgz");
    };
    const sdkTar = process.env.EFFORT_TEST_SDK_ARCHIVE ?? pack(join(webSource, "packages/client-ts"));
    const gatewayTar = pack(gatewaySource, { ...env, EFFORT_GATEWAY_HOST_RELEASE: hostRelease });
    for (const install of [gateway, peerInstall]) {
      writeFileSync(join(install, "package.json"), '{"name":"isolated-gateway","private":true}\n');
      isolatedExec("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", sdkTar, gatewayTar], install);
    }
    assert.equal(existsSync(join(gateway, "node_modules/electron")), false);
    assert.equal(existsSync(join(gateway, "node_modules/@effort/engine-node")), false);

    const cliSource = join(temp, "cli-source"), cli = join(temp, "cli");
    const commands = join(temp, "commands.json");
    mkdirSync(join(cliSource, "scripts"), { recursive: true });
    for (const path of ["bin", "src", "package.json", "scripts/build.mjs"]) {
      cpSync(join(root, "apps/cli", path), join(cliSource, path), { recursive: true });
    }
    cpSync(join(engine, "src/engine/commands.json"), commands);
    isolatedExec(node, [join(cliSource, "scripts/build.mjs"), "--commands", commands,
      "--sdk", join(gateway, "node_modules/@effort/client-ts"), "--output", cli], cliSource);
    const standaloneCli = join(cli, "bin/rex-effort");

    const operationsUrl = pathToFileURL(join(gateway, "node_modules/@effort/gateway/dist/browserOperations.js")).href;
    const { browserSdkHandlers } = await import(operationsUrl);
    const { gatewayProvisioningJournal } = await import(new URL("provisioningJournal.js", operationsUrl).href);
    const sdkUrl = pathToFileURL(join(gateway, "node_modules/@effort/client-ts/dist/index.js")).href;
    const { EngineError } = await import(sdkUrl);
    // A host not (yet) reachable: only a session that was live says "away"; a closed one stays closed.
    const { HostConnection } = await import(new URL("peers.js", operationsUrl).href);
    const savedState = join(temp, "away-state");
    mkdirSync(join(savedState, "hosts"), { recursive: true });
    writeFileSync(join(savedState, "hosts/studio.json"), JSON.stringify({ summaries: [{ name: "Open", live: true }, { name: "Closed", live: false }] }));
    const awayHost = new HostConnection({ name: "studio", url: "http://studio.invalid" }, {
      emit() {}, version: "0", stateDir: savedState, fetch: () => new Promise(() => {}),
    });
    await awayHost.start();
    assert.deepEqual(awayHost.summaries.map(row => [row.name, row.live, row.away]),
      [["Open@studio", false, true], ["Closed@studio", false, undefined]]);
    awayHost.stop();
    const calls = [];
    const newBlock = "block:from-owner";
    const owner = {
      generation: Symbol("owner"),
      operations: ["transcript.slice"],
      subscribeTranscript: () => () => {},
      requestEngine: async (operation, params) => {
        calls.push({ operation, params });
        if (operation === "caller.resolve") return { effort, block: newBlock };
        return { text: "scoped output" };
      },
    };
    const published = browserSdkHandlers({
      ready: () => true, ownerLink: async () => owner, requestEngine: owner.requestEngine,
    }, () => {});
    await published.handlers.transcriptSlice(newBlock, { limit: 20 });
    assert.equal(await published.handlers.capture(newBlock), "scoped output");
    assert.deepEqual(calls, [
      { operation: "caller.resolve", params: { block: newBlock } },
      { operation: "transcript.slice", params: { effort, block: newBlock, query: { limit: 20 } } },
      { operation: "caller.resolve", params: { block: newBlock } },
      { operation: "terminal.capture", params: { effort, block: newBlock, lines: 400 } },
    ]);

    const archiveCalls = [];
    const duplicate = browserSdkHandlers({
      ready: () => true,
      requestEngine: async (operation, params) => {
        archiveCalls.push(operation);
        if (operation === "caller.resolve") throw new EngineError("operation_failed", "no Rex session named " + params.block);
        if (operation === "portfolio") return ["Archive A", "Archive B"].map(name => ({ name, effort: true }));
        assert.equal(operation, "archived");
        return [{ id: archived }];
      },
    }, () => {}).handlers;
    await assert.rejects(duplicate.transcriptSlice(archived), /belongs to more than one effort/);
    await assert.rejects(duplicate.capture(archived), /belongs to more than one effort/);
    assert.deepEqual(archiveCalls, ["caller.resolve", "portfolio", "archived", "archived",
      "caller.resolve", "portfolio", "archived", "archived"]);

    const forbidden = browserSdkHandlers({
      ready: () => true,
      requestEngine: async operation => {
        if (operation === "portfolio") return [];
        assert.equal(operation, "caller.resolve");
        throw new EngineError("operation_failed", "Permission denied");
      },
    }, () => {}).handlers;
    await assert.rejects(forbidden.transcriptSlice(newBlock), /Permission denied/);
    await assert.rejects(forbidden.capture(newBlock), /Permission denied/);

    const legacy = browserSdkHandlers({
      ready: () => true,
      ownerLink: async () => ({ operations: ["terminal.history"] }),
      requestEngine: async (operation, params) => {
        if (operation === "caller.resolve" || operation === "terminal.capture")
          throw new EngineError("unsupported_operation", "Unsupported engine operation");
        if (operation === "portfolio") return [{ name: effort, live: true, effort: true }];
        if (operation === "archived") return [{ id: archived }];
        if (operation === "board") return { blocks: [{ id: "block:replacement", predecessor: newBlock, previous: ["block:oldest"] }] };
        if (operation === "archived.screen") {
          assert.deepEqual(params, { block: archived });
          return archivedText;
        }
        assert.equal(operation, "terminal.history");
        assert.equal(params.effort, effort);
        return { messages: [{ text: "legacy live history" }] };
      },
    }, () => {}).handlers;
    for (const block of [newBlock, "block:oldest"])
      assert.deepEqual((await legacy.transcriptSlice(block)).messages, [{ text: "legacy live history" }]);
    assert.equal(await legacy.capture(archived), archivedText);

    const offline = browserSdkHandlers({
      ready: operation => operation !== "portfolio",
      requestEngine: async (operation, params) => {
        if (operation === "caller.resolve") return null;
        assert.equal(operation, "terminal.capture");
        assert.deepEqual(params, { effort, block: archived, lines: 400 });
        return { text: archivedText };
      },
    }, () => {}).handlers;
    await assert.rejects(offline.capture(archived), /inventory is unavailable/);
    assert.equal(await offline.capture({ block: archived, effort }), archivedText);

    const explicit = browserSdkHandlers({
      ready: () => false,
      requestEngine: async (operation, params) => {
        assert.equal(operation, "terminal.history");
        assert.deepEqual(params, { effort, block: archived, query: { limit: 20 } });
        return { messages: [] };
      },
    }, () => {}).handlers;
    await explicit.transcriptSlice({ effort, block: archived }, { limit: 20 });

    // A directly opened plain Board can precede any sidebar portfolio read.
    const previewBlock = "block:plain", previewName = "Plain Rex";
    const previewCalls = [];
    const tty = "\x1b[32m$ echo keep-me\x1b[0m\nkeep-me";
    let configured = false;
    const preview = browserSdkHandlers({
      ready: () => true,
      requestEngine: async (operation, params) => {
        previewCalls.push(operation);
        if (operation === "board") return { name: previewName, engine: null, blocks: [{ id: previewBlock }] };
        if (operation === "portfolio") return [{ name: previewName, live: true, effort: configured }];
        assert.equal(params.block, previewBlock);
        if (operation === "caller.resolve") return configured ? { effort: previewName, block: previewBlock } : null;
        if (operation === "screen") return tty;
        if (operation === "terminal.capture") throw Error("configured capture refused");
        throw Error("unexpected preview operation " + operation);
      },
    }, () => {});
    await preview.handlers.board(previewName);
    assert.equal(await preview.handlers.capture(previewBlock), tty);
    assert.deepEqual(previewCalls.splice(0), ["board", "caller.resolve", "portfolio", "screen"]);
    configured = true;
    await assert.rejects(preview.handlers.capture(previewBlock), /configured capture refused/);
    assert.deepEqual(previewCalls, ["caller.resolve", "terminal.capture"]);

    const plain = { session_id: "session:plain", label: "Plain Rex" };
    let sessions = [plain];
    let loseReply = false;
    const writes = [];
    const registration = browserSdkHandlers({
      requestEngine: async (operation, params) => {
        if (operation === "call") {
          assert.deepEqual(params, { method: "session.list" });
          return { sessions };
        }
        writes.push({ operation, params });
        if (operation === "block.send") return { status: "delivered" };
        if (loseReply) throw new EngineError("disconnected_after_dispatch", "reply lost");
        return { phase: "complete", operation, requestId: params.requestId, effort: {} };
      },
    }, () => {}, gatewayProvisioningJournal(state, socket)).handlers;
    const binding = { effort, block: lead, project: '["local","/project"]', session: "thread", kind: "codex", terminal: true };
    await registration.send(effort, lead, "hello", binding);
    assert.deepEqual(writes.shift(), { operation: "block.send", params: { effort, block: lead, text: "hello", binding } });
    for (const name of [plain.label, plain.session_id]) {
      await registration.init(name);
      const write = writes.shift();
      assert.equal(write.operation, "effort.init");
      assert.ok(write.params.requestId);
      assert.deepEqual(write.params, { host: "local", session: plain.session_id, requestId: write.params.requestId });
    }
    await assert.rejects(registration.init("Plain"), /exact live Rex session/);
    sessions = [plain, { ...plain, session_id: "session:other" }];
    await assert.rejects(registration.init(plain.label), /exact live Rex session/);
    assert.deepEqual(writes, []);
    loseReply = true;
    await assert.rejects(registration.init(plain.session_id), /has not confirmed this setup request/);
    assert.equal(writes.length, 1, "do not replay registration after dispatch");

    writeFileSync(env.GIT_CONFIG_GLOBAL, "[user]\nname=Fixture\nemail=fixture@example.invalid\n");
    isolatedExec("git", ["init", "-q", "-b", "main"], repo);
    isolatedExec("git", ["commit", "--allow-empty", "-qm", "fixture"], repo);
    isolatedExec("git", ["worktree", "add", "-qb", "predecessor", join(worktrees, "predecessor")], repo);
    writeFileSync(join(home, "efforts", effort + ".json"), JSON.stringify({
      session: effort, state: join(state, effort, "state.json"), orchestrator: "Lead", auto_detach: false, nudge_max: 0,
      burst: { default: "fixture", worktrees,
        agents: { fixture: { cmd: "fixture-harness", kind: "opencode" } },
        profiles: { fixture: { agent: "fixture", place: "worktree", until: "report", skills: [] } } },
    }));
    mkdirSync(join(state, effort));
    writeFileSync(archivedFile, "Older line.\n".repeat(401) + archivedText);
    writeFileSync(localTranscript, transcriptLine("Local archived transcript"));
    writeFileSync(join(state, effort, "state.json"), JSON.stringify({ spawned: {
      [predecessor]: { name: "Predecessor", dir: join(worktrees, "predecessor"), kind: "opencode" },
    }, archived: { [archived]: {
      name: "Retired", role: "agent", profile: null, task: "", cwd: repo,
      screen: archivedFile, transcript: localTranscript, kind: "claude",
      report: null, prs: [], branch: null, closed_at: "2026-01-02T03:04:05.000Z",
    } },
      transcripts: { [lead]: { transcript_path: localTranscript, kind: "claude" } },
    }));
    writeFileSync(join(temp, "rex.json"), JSON.stringify({ sid, ids: { Lead: lead, Predecessor: predecessor } }));
    writeFileSync(join(temp, "blocks.json"), JSON.stringify(Object.fromEntries([
      [lead, "Lead", repo], [predecessor, "Predecessor", join(worktrees, "predecessor")],
    ].map(([id, label, cwd]) => [id, {
      block: { block_id: id, label, creator_name: "com.superlogical.terminal" },
      status: { records: [{ app: "opencode", state: "working" }] },
      process: { foreground: { cwd, name: "fixture-harness" } },
    }]))));
    writeFileSync(join(temp, "events.jsonl"), "");
    const rexFixture = readFileSync(join(root, "apps/desktop/scripts/fixtures/burst-rex.cjs"), "utf8");
    // Engine workers keep HOME but drop the harness's test-only environment variable.
    writeFileSync(join(bin, "rex"), "#!" + node + "\n" +
      "process.env.EFFORT_BURST_FIXTURE ??= require('node:path').dirname(process.env.HOME);\n" + rexFixture, { mode: 0o700 });

    const compatibilityCli = join(engine, "bin/rex-effort");
    const publicCli = [standaloneCli, cli];
    const entrypoints = existsSync(compatibilityCli) ? [[compatibilityCli, gateway], publicCli] : [publicCli];
    const [entry, callerDirectory] = entrypoints[0];
    daemon = child(repo, env, join(engine, "bin/rex-effort-engine"), "serve", "--daemon");
    await until(() => existsSync(socket), "engine socket");
    const launcher = join(gateway, "node_modules/@effort/gateway/bin/rex-effort-gateway.mjs");
    const selected = { ...env, REX_EFFORT_GATEWAY_ENTRY: launcher, REX_EFFORT_ENGINE_SOCKET: socket,
      REX_EFFORT_WEB_ROOT: web, REX_EFFORT_HTTP_PORT: "0" };
    const password = isolatedExec(node, [entry, "serve", "--password", "show"], callerDirectory, selected).trim();
    assert.equal(isolatedExec(node, [launcher, "--password", "show"], gateway).trim(), password);
    assert.match(password, /^[A-Za-z0-9_-]{20,}$/);
    assert.equal(isolatedExec(node, [standaloneCli, "serve", "--password", "show"], cli, selected, 5000).trim(), password);
    for (const [entry, cwd] of entrypoints) {
      for (const flags of [["--password", "reset", "--help"], ["--http", "--help"]]) {
        const help = isolatedExec(node, [entry, "serve", ...flags], cwd, selected, 5000);
        assert.match(help, /usage: rex-effort serve/);
      }
      assert.equal(isolatedExec(node, [launcher, "--password", "show"], gateway).trim(), password);
      assert.throws(() => isolatedExec(node, [entry, "serve", "--password", "reset", "--unknown"], cwd, selected, 5000),
        error => error.status === 1 && error.stderr.includes("unknown option: --unknown"));
      assert.equal(isolatedExec(node, [launcher, "--password", "show"], gateway).trim(), password);
    }
    if (process.platform !== "darwin") {
      for (const flags of [["--install"], ["--uninstall"]]) {
        assert.throws(() => isolatedExec(node, [entry, "serve", "--http", ...flags], callerDirectory, selected, 5000),
          error => error.status === 1 && error.stderr.includes("launchd requires macOS"));
      }
    }
    const portOf = service => until(() => /Effort bridge on http:\/\/127\.0\.0\.1:(\d+)/.exec(service.stderr())?.[1], "gateway port");
    const auth = { authorization: "Bearer " + password };
    const data = args => ({ method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(args) });
    server = child(cli, selected, standaloneCli, "serve", "--http");
    const standaloneBoard = "http://127.0.0.1:" + await portOf(server) + "/bridge/board";
    assert.equal((await fetch(standaloneBoard, { ...data([effort]), headers: { "content-type": "application/json" } })).status, 401);
    const board = await until(async () => {
      const response = await fetch(standaloneBoard, data([effort]));
      if (response.status === 202) return false;
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    }, "authenticated Board through standalone CLI");
    assert.equal(board.name, effort);
    assert.ok(board.blocks.some(block => block.id === predecessor));
    assert.deepEqual(await stop(server), [0, null]);
    server = undefined;

    const peerRoot = join(temp, "remote"), peerHome = join(peerRoot, "home"), peerState = join(peerRoot, "state");
    const peerSocket = join(peerState, "serve.sock");
    mkdirSync(peerRoot);
    cpSync(home, peerHome, { recursive: true });
    cpSync(state, peerState, { recursive: true, filter: path => !path.endsWith(".sock") && !path.endsWith(".lock") });
    const peerConfig = join(peerHome, "efforts", effort + ".json");
    const peerStateFile = join(peerState, effort, "state.json");
    writeFileSync(peerConfig, JSON.stringify({ ...JSON.parse(readFileSync(peerConfig, "utf8")), state: peerStateFile }));
    const peerArchived = join(peerState, effort, "retired.scrollback");
    const peerTranscript = join(peerState, effort, "retired.jsonl");
    writeFileSync(peerTranscript, transcriptLine("Studio archived transcript"));
    const peerRecord = JSON.parse(readFileSync(peerStateFile, "utf8"));
    peerRecord.archived[archived].screen = peerArchived;
    peerRecord.archived[archived].transcript = peerTranscript;
    peerRecord.transcripts[lead].transcript_path = peerTranscript;
    writeFileSync(peerStateFile, JSON.stringify(peerRecord));
    for (const file of ["rex.json", "blocks.json", "events.jsonl"]) cpSync(join(temp, file), join(peerRoot, file));
    const peerPassword = "independent-fixture-peer";
    const peerEnv = { ...env, HOME: peerHome, REX_EFFORT_HOME: peerHome, REX_EFFORT_STATE: peerState,
      EFFORT_BURST_FIXTURE: peerRoot, REX_EFFORT_BRIDGE_PASSWORD: peerPassword };
    remoteDaemon = child(repo, peerEnv, join(engine, "bin/rex-effort-engine"), "serve", "--daemon");
    await until(() => existsSync(peerSocket), "peer engine owns a different socket");
    peer = child(peerInstall, peerEnv, join(peerInstall, "node_modules/@effort/gateway/bin/rex-effort-gateway.mjs"),
      "--socket", peerSocket, "--port", "0");
    const peerUrl = "http://127.0.0.1:" + await portOf(peer);
    controlled = await faultProxy(peerUrl);
    writeFileSync(join(home, "burst.json"), JSON.stringify({ hosts: { studio: controlled.url } }));
    writeFileSync(join(home, "host-passwords.json"), JSON.stringify({ studio: peerPassword }), { mode: 0o600 });
    const freshGateway = () => child(callerDirectory, selected, entry, "serve", "--http");
    async function directHistory(base, block, expected, { waitForInventory = false } = {}) {
      await until(async () => {
        const response = await fetch(base + "/bridge/transcriptSlice", data([block, { limit: 20 }]));
        const result = await response.json();
        if (response.status === 503 && /unavailable|connection|starting|not reachable/i.test(String(result?.error))) return false;
        // A fresh listener can accept this block-only read before the SDK receives the owner's state.
        // Wait for that specific response without priming a Board or changing the requested scope.
        if (waitForInventory && typeof block === "string" && response.status === 500
          && result?.error === "The host's block inventory is unavailable. Specify the effort to read this block.") return false;
        assert.equal(response.status, 200, JSON.stringify(result));
        assert.deepEqual(result.messages.map(message => message.text), [expected]);
        return true;
      }, "direct history for " + block);
    }
    server = freshGateway();
    const firstUrl = "http://127.0.0.1:" + await portOf(server);
    await directHistory(firstUrl, lead, "Local archived transcript", { waitForInventory: true });
    await directHistory(firstUrl, archived, "Local archived transcript");
    await directHistory(firstUrl, archived + "@studio", "Studio archived transcript");
    await directHistory(firstUrl, { block: archived + "@studio", effort: effort + "@studio" }, "Studio archived transcript");
    assert.deepEqual(await stop(server), [0, null]);
    server = freshGateway();
    const port = await portOf(server);
    const url = "http://127.0.0.1:" + port;
    await directHistory(url, archived, "Local archived transcript", { waitForInventory: true });
    await directHistory(url, archived + "@studio", "Studio archived transcript");
    const archiveWithoutBoard = await fetch(url + "/bridge/capture", data([archived]));
    assert.equal(archiveWithoutBoard.status, 200, await archiveWithoutBoard.clone().text());
    assert.equal((await archiveWithoutBoard.json()).split("\n").at(-1), archivedText);
    assert.equal((await fetch(url + "/bridge/transcriptSlice", {
      ...data([archived]), headers: { "content-type": "application/json" },
    })).status, 401);
    // Arguments of the wrong shape are the caller's mistake: 400 invalid_request, never a server fault (EFT-332).
    for (const [method, args] of [["transcriptSlice", [archived, { path: localTranscript }]], ["board", []], ["board", [42]],
      ["configSet", [null, null, null]], ["notes", ["../../etc"]], ["transcriptSlice", [effort, "block:nope", -1, 1e12]]]) {
      const refused = await fetch(url + "/bridge/" + method, data(args));
      assert.equal(refused.status, 400, method + " " + JSON.stringify(args));
      assert.deepEqual(await refused.json(), { error: "Invalid parameters for " + method + ".", code: "invalid_request" });
    }
    assert.equal((await fetch(url + "/bridge/board", { ...data([effort]), headers: { "content-type": "application/json" } })).status, 401);
    const info = await (await fetch(url + "/bridge/info", { headers: auth })).json();
    assert.deepEqual(info.methods.sort(), ["addNote", "archived", "board", "burst", "burstCheck", "capture", "closeBlock", "closeEffort",
      "configPatch", "configSet", "configUnset", "handoff", "hosts", "init", "inspectProject", "leadBinding", "newEffort",
      "notes", "openProjectLead", "operationLookup", "poll", "portfolio", "profiles", "projectConfig",
      "projectConfigUpdate", "projectProvider", "prompt", "promptSet", "retire", "send", "settings", "setupStatus", "sweep", "transcriptSlice",
      "upkeepApply", "upkeepPreview"].sort());
    assert.equal(info.version, hostRelease);
    assert.equal(info.artifactVersion, JSON.parse(readFileSync(join(root, "packages/gateway/package.json"), "utf8")).version);
    // The browser shows the settings this host refuses (harness commands and flags) as read-only (EFT-280).
    assert.equal(info.settingsWrites, "scoped");
    for (const name of ["requestEngine", "linear-credential-changed", "saveLinearKey", "dictate", "file",
      "approve", "live", "key", "answerPrompt", "terminal.approve", "service.start", "hostSet"]) {
      assert.equal(info.methods.includes(name), false);
      assert.equal((await fetch(url + "/bridge/" + name, data([]))).status, 404);
    }
    await until(async () => {
      const res = await fetch(url + "/bridge/board", data([effort]));
      if (res.status === 202) return false;
      assert.equal(res.status, 200, await res.text());
      return true;
    }, "gateway Board");
    await until(async () => {
      const response = await fetch(url + "/bridge/board", data([effort + "@studio"]));
      if (response.status === 202 || response.status === 503) return false; // not connected yet: the host is away
      assert.equal(response.status, 200);
      const board = await response.json();
      assert.equal(board.name, effort + "@studio");
      assert.equal(board.host, "studio");
      return true;
    }, "authenticated Board from the named peer");
    for (const block of [archived, archived + "@studio"]) {
      const capture = await fetch(url + "/bridge/capture", data([block]));
      assert.equal(capture.status, 200);
      const lines = (await capture.json()).split("\n");
      assert.equal(lines.length, 400);
      assert.equal(lines.at(-1), archivedText);
    }
    const invalidCapture = await fetch(url + "/bridge/capture", data([archivedFile]));
    assert.equal(invalidCapture.status, 400);
    assert.equal((await invalidCapture.json()).code, "invalid_request");

    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH, headless: true,
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(temp, "browser-config"), XDG_CACHE_HOME: join(temp, "browser-cache") },
    });
    const context = await browser.newContext();
    const page = await context.newPage();
    const effortUrl = url + "/local/" + effort + "/";
    await page.goto(effortUrl + encodeURIComponent(lead));
    await page.getByRole("heading", { name: "Sign in to Effort" }).waitFor();
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByText("Local archived transcript", { exact: true }).waitFor();
    await page.goto(effortUrl);
    await page.getByRole("main").getByRole("link", { name: "Predecessor", exact: true }).waitFor();
    await page.evaluate(() => {
      window.gatewayProof = { ready: false, patches: [] };
      const stream = new EventSource("/bridge/events");
      stream.onopen = () => { window.gatewayProof.ready = true; };
      stream.onmessage = event => {
        const payload = JSON.parse(event.data);
        if (payload.patch) window.gatewayProof.patches.push(payload.patch);
      };
    });
    await page.waitForFunction(() => window.gatewayProof.ready);
    const requestId = "isolated-gateway-proof";
    const receipt = await fetch(url + "/bridge/burst", data([effort, { profile: "fixture", name: "Queued", task: "Verify the installed gateway", after: predecessor, requestId }]));
    assert.equal(receipt.status, 200);
    const result = await receipt.json();
    assert.equal(result.phase, "queued", JSON.stringify(result));
    await page.waitForFunction(name => window.gatewayProof.patches.some(patch => patch.effort === name), effort);
    await page.locator('[data-checkout-plan="queued"]').getByText("Queued", { exact: true }).first().waitFor();
    assert.equal((await fetch(url + "/bridge/burst", data([effort, {
      profile: "fixture", task: "Unexpected field", after: predecessor, callerBlock: lead,
    }]))).status, 400);
    const unknownHost = await fetch(url + "/bridge/send", data([effort + "@studio", predecessor + "@laptop", "wrong host"]));
    assert.equal(unknownHost.status, 404);
    assert.equal((await unknownHost.json()).code, "not_found");
    const localQueue = await (await fetch(url + "/bridge/board", data([effort]))).json();
    assert.equal(localQueue.queue.some(row => row.name === "Queued"), true);

    const remoteEffort = effort + "@studio";
    await page.goto(url + "/studio/" + encodeURIComponent(remoteEffort) + "/");
    await page.getByRole("main").getByRole("link", { name: "Predecessor", exact: true }).waitFor();
    const before = await (await fetch(peerUrl + "/bridge/board", {
      ...data([effort]), headers: { ...data([]).headers, authorization: "Bearer " + peerPassword },
    })).json();
    const remoteId = "isolated-gateway-uncertain";
    controlled.cutReply(remoteId);
    const unknown = await page.evaluate(async ({ effort, predecessor, requestId }) => {
      const response = await fetch("/bridge/burst", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify([effort, { profile: "fixture", name: "RemoteQueued", task: "Prove remote acknowledgement recovery",
          after: predecessor, requestId }]) });
      return response.json();
    }, { effort: remoteEffort, predecessor: predecessor + "@studio", requestId: remoteId });
    assert.equal(unknown.phase, "uncertain", JSON.stringify(unknown));
    assert.equal(unknown.effort, remoteEffort);
    assert.equal(unknown.requestId, remoteId);
    assert.equal(controlled.deliveries(), 1);
    const recovered = await (await fetch(url + "/bridge/operationLookup", data([remoteEffort, remoteId]))).json();
    assert.equal(recovered.result.phase, "queued");
    assert.equal(recovered.result.requestId, remoteId);
    const remoteRow = page.locator('[data-checkout-plan="queued"]').getByText("RemoteQueued", { exact: true }).first();
    await remoteRow.waitFor();
    controlled.inject({ effort, home: before, revision: before.revision });
    await page.waitForTimeout(300);
    assert.equal(await remoteRow.isVisible(), true);
    controlled.pause();
    await until(async () => {
      const hosts = await (await fetch(url + "/bridge/hosts", data([]))).json();
      return hosts.some(host => host.name === "studio" && host.state === "down");
    }, "peer unavailable after SSE disconnect");
    // A host that is down is away, not a failed request: 503 with its cause (EFT-302).
    const away = await fetch(url + "/bridge/board", data([remoteEffort]));
    assert.equal(away.status, 503);
    assert.equal((await away.json()).code, "host_unreachable");
    // The barrier: assert only once the browser has taken in that the host is away, not just the gateway.
    const lastBoard = page.getByRole("alert").getByText("Showing the last Board of " + before.session);
    const burstButton = page.getByRole("button", { name: "Burst", exact: true });
    await lastBoard.waitFor();
    assert.equal(await burstButton.count(), 0);
    const postsWhileAway = controlled.burstPosts();
    const awayAction = await fetch(url + "/bridge/burst", data([remoteEffort, {
      profile: "fixture", name: "AwayDenied", task: "The host is away", after: predecessor + "@studio", requestId: "away-no-dispatch",
    }]));
    assert.equal(awayAction.status, 503);
    assert.equal((await awayAction.json()).code, "host_unreachable");
    assert.equal(controlled.burstPosts(), postsWhileAway);
    assert.equal(await remoteRow.isVisible(), true);
    const healthy = await (await fetch(url + "/bridge/board", data([effort]))).json();
    assert.equal(healthy.queue.some(row => row.name === "Queued"), true);
    assert.equal(healthy.queue.some(row => row.name === "RemoteQueued"), false);
    assert.equal(healthy.queue.some(row => row.name === "AwayDenied"), false);
    controlled.resume({ legacy: true });
    await until(async () => {
      const hosts = await (await fetch(url + "/bridge/hosts", data([]))).json();
      return hosts.some(host => host.name === "studio" && host.state === "outdated");
    }, "older gateway reconnected");
    const beforeLegacy = controlled.burstPosts();
    const refused = await fetch(url + "/bridge/burst", data([remoteEffort, {
      profile: "fixture", name: "LegacyDenied", task: "This method is absent from the older peer", after: predecessor + "@studio",
      requestId: "older-peer-no-dispatch",
    }]));
    assert.equal(refused.status, 500);
    assert.match((await refused.json()).error, /no burst/i);
    assert.equal(controlled.burstPosts(), beforeLegacy);
    assert.equal((await fetch(url + "/bridge/board", data([remoteEffort]))).status, 200);
    controlled.pause();
    controlled.resume();
    await until(async () => {
      const hosts = await (await fetch(url + "/bridge/hosts", data([]))).json();
      return hosts.some(host => host.name === "studio" && host.state === "up");
    }, "remote gateway event stream reopened");
    // Host status can arrive before the renderer has refreshed the remote Board.
    await remoteRow.waitFor();
    await lastBoard.waitFor({ state: "hidden" });
    await burstButton.waitFor();
    assert.equal(controlled.deliveries(), 1);
    assert.equal(controlled.burstPosts(), 1);

    await context.close();
    assert.deepEqual(await stop(server), [0, null]);
    server = undefined;
    assert.deepEqual(await stop(peer), [0, null]);
    peer = undefined;

    const gatewayRequire = createRequire(join(gateway, "package.json"));
    const { createClient } = await import(pathToFileURL(gatewayRequire.resolve("@effort/client-ts")).href);
    const { socketTransport } = await import(pathToFileURL(gatewayRequire.resolve("@effort/client-ts/node")).href);
    client = createClient({ connect: socketTransport(socket) });
    client.start();
    await until(() => client.ready("operation.lookup"), "engine lookup after gateway shutdown");
    const lookup = await client.requestEngine("operation.lookup", { effort, requestId });
    assert.equal(lookup?.result.phase, "queued");
    assert.equal(lookup?.result.requestId, requestId);
    const remoteClient = createClient({ connect: socketTransport(peerSocket) });
    try {
      remoteClient.start();
      await until(() => remoteClient.ready("operation.lookup"), "remote engine stays up");
      const saved = await remoteClient.requestEngine("operation.lookup", { effort, requestId: remoteId });
      assert.equal(saved?.result.phase, "queued");
      assert.equal(saved?.result.requestId, remoteId);
      assert.equal(await client.requestEngine("operation.lookup", { effort, requestId: remoteId }), null);
    } finally {
      remoteClient.stop();
    }
    const artifactDir = process.env.EFFORT_STANDALONE_ARTIFACT_DIR;
    if (artifactDir) {
      const gatewayArtifact = resolve(artifactDir, "gateway");
      const webArtifact = resolve(artifactDir, "web");
      mkdirSync(gatewayArtifact, { recursive: true });
      mkdirSync(webArtifact, { recursive: true });
      cpSync(gatewayTar, join(gatewayArtifact, basename(gatewayTar)));
      isolatedExec("tar", ["-czf", join(webArtifact, "effort-web.tar.gz"), "-C", web, "."], temp);
    }
    console.log("Verified standalone CLI gateway launch and password, authenticated browser workflow, stale patch, gateway outage and reconnect, and independent durable receipt after a lost acknowledgement.");
  } catch (error) {
    console.error({ daemon: daemon?.stderr(), gateway: server?.stderr(), peer: peer?.stderr() });
    throw error;
  } finally {
    client?.stop();
    await browser?.close();
    if (server) await stop(server);
    if (peer) await stop(peer);
    if (controlled) await controlled.stop();
    if (remoteDaemon) await stop(remoteDaemon);
    if (daemon) await stop(daemon);
    rmSync(temp, { recursive: true, force: true });
  }
});
