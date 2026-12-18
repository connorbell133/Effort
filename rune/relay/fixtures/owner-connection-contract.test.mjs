import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createClient } from "../../../packages/client-ts/dist/index.js";
import { socketTransport } from "../../../packages/client-ts/dist/node.js";
import { committedConnections, openCommittedConnection } from "../../../packages/gateway/src/committedConnections.ts";
import { routeHosts } from "../../../packages/gateway/src/router.ts";

const execute = promisify(execFile);
const engine = fileURLToPath(new URL("../../../engine/node/bin/rex-effort-engine", import.meta.url));
const migration = new URL("../../../engine/node/src/engine/connectionMigration.ts", import.meta.url).href;
const ownerModule = new URL("../../../engine/node/src/engine/connectionOwner.ts", import.meta.url).href;
const routing = new URL("../../../packages/gateway/src/routingSettings.ts", import.meta.url).href;
const peers = new URL("../../../packages/gateway/src/peers.ts", import.meta.url).href;
const routerModule = new URL("../../../packages/gateway/src/router.ts", import.meta.url).href;
const store = "host-connections.v1.json";
const short = { timeout: 20_000 };

const reportsNoSecret = (secret, ...items) => {
  assert.equal(JSON.stringify(items).includes(secret), false);
};

async function fixture(t, address = "http://127.0.0.1:12321") {
  const home = await mkdtemp(join(tmpdir(), "eft-owner-connections-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const state = join(home, "state");
  const trace = join(home, "trace.jsonl");
  const env = { HOME: home, PATH: home, REX_EFFORT_HOME: home, REX_EFFORT_STATE: state, REX_EFFORT_TRACE_FILE: trace };
  const run = source => execute(process.execPath, ["--input-type=module", "-e", source], { cwd: home, env });
  const convert = mode => run(`import { ${mode}LegacyConnections as migrate } from ${JSON.stringify(migration)}; migrate();`);
  const initial = { hosts: { studio: address }, bridgeNames: ["sample.invalid"] };
  await writeFile(join(home, "burst.json"), JSON.stringify(initial));
  const secret = randomUUID();
  await writeFile(join(home, "host-passwords.json"), JSON.stringify({ studio: secret }), { mode: 0o600 });

  function start() {
    const child = spawn(process.execPath, [engine, "serve", "--daemon"], { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] });
    const stopped = once(child, "close");
    let logs = "";
    child.stderr.on("data", data => logs += data);
    child.stdout.on("data", data => logs += data);
    const clients = [];
    let shutdown;
    function stop() {
      return shutdown ??= (async () => {
        for (const sdk of clients) sdk.stop();
        child.kill("SIGTERM");
        await stopped;
      })();
    }
    t.after(stop);
    async function connect({ loseEditAck = false } = {}) {
      const transport = socketTransport(join(state, "serve.sock"));
      const replies = [];
      const diagnostics = [];
      const sdk = createClient({
        retryMs: 25,
        onDiagnostic: event => diagnostics.push(event),
        connect(receiver) {
          let editId;
          const link = transport({
            ...receiver,
            line(line) {
              const reply = JSON.parse(line);
              replies.push(reply);
              if (loseEditAck && editId && reply.id === editId && reply.result?.status === "known") {
                link.close();
                return;
              }
              receiver.line(line);
            },
          });
          return {
            close: link.close,
            write(line) {
              const request = JSON.parse(line);
              if (request.op === "hosts.connections.edit") editId = request.id;
              link.write(line);
            },
          };
        },
      });
      clients.push(sdk);
      sdk.start();
      const owner = await sdk.ownerLink(AbortSignal.timeout(6_000));
      return { owner, replies, diagnostics };
    }
    return { connect, stop, logs: () => logs };
  }
  return { home, env, secret, initial, run, convert, start, trace };
}

const read = owner => owner.requestEngine("hosts.connections.read", {});
const edit = (owner, request) => owner.requestEngine("hosts.connections.edit", request);
const lookup = (owner, { ownerId, requestId }) => owner.requestEngine("hosts.connections.lookup", { ownerId, requestId });
const action = (ownerId, input) => ({ ownerId, requestId: randomUUID(), ...input });

test("private capabilities are gated, legacy paths refuse a provisioned home, and offline rollback restores the latest pair", short, async t => {
  const f = await fixture(t);
  const legacy = f.start();
  const { owner: old } = await legacy.connect();
  assert.equal(old.operations.includes("hosts.connections.edit"), false);
  assert.equal(old.operations.includes("hosts.connections.lookup"), false);
  assert.equal((await read(old)).status, "disabled");
  await assert.rejects(f.convert("import"), /Stop the connection owner/);
  await legacy.stop();
  await f.convert("import");

  const active = f.start();
  const { owner } = await active.connect();
  assert.equal(owner.operations.includes("hosts.connections.edit"), true);
  assert.equal(owner.operations.includes("hosts.connections.lookup"), true);
  const before = await read(owner);
  assert.deepEqual(before.rows, [{ name: "studio", url: f.initial.hosts.studio, revision: 1, passwordPresent: true }]);
  for (const operation of ["settings.editor.set", "settings.editor.patch", "settings.editor.unset"]) {
    const params = { scope: { kind: "global" }, key: "burst.hosts",
      ...(operation.endsWith("set") && !operation.endsWith("unset") ? { value: "{}" }
        : operation.endsWith("patch") ? { fields: { spare: "http://127.0.0.1:12322" } } : {}) };
    await assert.rejects(owner.requestEngine(operation, params), /Connections now belong/);
  }
  await assert.rejects(owner.requestEngine("hosts.routes.set", { routes: [] }), /Connections now belong/);
  const direct = params => execute(process.execPath, [engine, ...params], { cwd: f.home, env: f.env });
  await assert.rejects(direct(["config", "--global", "unset", "hosts"]), /Connections now belong/);
  await assert.rejects(direct(["desktop-hosts", "{}"]), /Connections now belong/);
  const legacyView = await f.run(`
    import { readRoutingSettings, legacyConnectionsAvailable } from ${JSON.stringify(routing)};
    import { hostPasswords } from ${JSON.stringify(peers)};
    import { routeHosts } from ${JSON.stringify(routerModule)};
    const store = hostPasswords();
    let saveRefused = false; let probeCalled = false; let actionRefused = false;
    try { await store.save({}); } catch { saveRefused = true; }
    const router = routeHosts({}, {
      hosts: () => readRoutingSettings().hosts,
      legacyConnectionsAvailable, passwords: store,
      subscribe: () => () => {},
      checkPassword: async () => { probeCalled = true; },
    });
    try { await router.handlers.hostSet("studio", "http://127.0.0.1:12322"); } catch { actionRefused = true; }
    console.log(JSON.stringify({ routes: readRoutingSettings(), credentialCount: Object.keys(store.read()).length, saveRefused, probeCalled, actionRefused }));
  `);
  reportsNoSecret(f.secret, legacyView.stdout, legacyView.stderr);
  assert.deepEqual(JSON.parse(legacyView.stdout), {
    routes: { bridgeNames: ["sample.invalid"] }, credentialCount: 0, saveRefused: true, probeCalled: false, actionRefused: true,
  });
  assert.equal((await stat(join(f.home, store))).mode & 0o777, 0o600);
  const removed = await edit(owner, action(before.ownerId, { name: "studio", expectedRevision: 1, action: { kind: "remove" } }));
  assert.equal(removed.receipt.outcome, "committed");
  await active.stop();
  await f.convert("export");
  await assert.rejects(stat(join(f.home, store)), { code: "ENOENT" });
  assert.deepEqual(JSON.parse(await readFile(join(f.home, "burst.json"), "utf8")), { ...f.initial, hosts: {} });
  assert.deepEqual(JSON.parse(await readFile(join(f.home, "host-passwords.json"), "utf8")), {});
});

test("an interrupted offline export keeps legacy paths gated and can be retried", short, async t => {
  const f = await fixture(t);
  await f.convert("import");
  const next = "http://127.0.0.1:12391";
  await f.run(`
    import { connectionOwner } from ${JSON.stringify(ownerModule)};
    import { randomUUID } from "node:crypto";
    const owner = connectionOwner(undefined, { probe: async () => true });
    const { ownerId } = owner.read();
    const reply = await owner.edit({ ownerId, requestId: randomUUID(), name: "studio", expectedRevision: 1,
      action: { kind: "edit", url: ${JSON.stringify(next)}, credential: { kind: "keep" } } });
    if (reply.receipt?.outcome !== "committed") process.exitCode = 1;
  `);
  const passwords = join(f.home, "host-passwords.json");
  await rename(passwords, join(f.home, "fixture-legacy-copy.json"));
  await mkdir(passwords);
  await assert.rejects(f.convert("export"));
  assert.equal((await stat(join(f.home, store))).isFile(), true);
  const gated = await f.run(`
    import { readRoutingSettings } from ${JSON.stringify(routing)};
    console.log(JSON.stringify(readRoutingSettings()));
  `);
  assert.deepEqual(JSON.parse(gated.stdout), { bridgeNames: ["sample.invalid"] });
  await rm(passwords, { recursive: true });
  await f.convert("export");
  assert.deepEqual(JSON.parse(await readFile(join(f.home, "burst.json"), "utf8")),
    { ...f.initial, hosts: { studio: next } });
  assert.equal(JSON.parse(await readFile(passwords, "utf8")).studio === f.secret, true);
  assert.equal((await stat(passwords)).mode & 0o777, 0o600);
  await assert.rejects(stat(join(f.home, store)), { code: "ENOENT" });
});

test("two SDK clients get explicit revision conflicts and recover a lost credential edit without replay or disclosure", short, async t => {
  const replacement = randomUUID();
  const otherPassword = randomUUID();
  let probes = 0;
  const server = createServer((req, res) => {
    probes++;
    if (req.url !== "/bridge/info" || req.headers.authorization !== `Bearer ${replacement}`) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ auth: true, methods: ["portfolio"] }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const f = await fixture(t, `http://127.0.0.1:${server.address().port}`);
  await f.convert("import");
  const service = f.start();
  const [electron, rune] = await Promise.all([service.connect(), service.connect({ loseEditAck: true })]);
  const before = await read(electron.owner);
  const credential = action(before.ownerId, { name: "studio", expectedRevision: 1,
    action: { kind: "edit", url: f.initial.hosts.studio, credential: { kind: "change", value: replacement } } });
  const other = action(before.ownerId, { name: "spare", expectedRevision: 0,
    action: { kind: "add", url: "http://127.0.0.1:12322", credential: { kind: "keep" } } });
  const [lost, concurrent] = await Promise.allSettled([edit(rune.owner, credential), edit(electron.owner, other)]);
  assert.equal(lost.status, "rejected");
  assert.equal(lost.reason.code, "disconnected_after_dispatch");
  assert.equal(concurrent.value.receipt.outcome, "committed");
  assert.deepEqual(lost.reason.originalParams, { ownerId: credential.ownerId, requestId: credential.requestId });
  const original = await lookup(electron.owner, credential);
  assert.equal(original.receipt.revision, 2);
  assert.equal(original.receipt.outcome, "committed");
  const beforeDuplicate = probes;
  assert.deepEqual(await edit(electron.owner, credential), { status: "request_id_reused" });
  assert.deepEqual(await edit(electron.owner, {
    ...credential, action: { ...credential.action, credential: { kind: "change", value: otherPassword } },
  }), { status: "request_id_reused" });
  assert.equal(probes, beforeDuplicate);
  assert.deepEqual(await lookup(electron.owner, credential), original);
  assert.deepEqual(await edit(electron.owner, { ...credential, name: "spare" }), { status: "request_id_reused" });
  assert.deepEqual(await lookup(electron.owner, { ...credential, ownerId: randomUUID() }), { status: "wrong_owner" });
  assert.deepEqual(await edit(electron.owner, { ...credential, ownerId: randomUUID() }), { status: "wrong_owner" });
  const stale = await edit(electron.owner, action(before.ownerId, { name: "studio", expectedRevision: 1, action: { kind: "remove" } }));
  assert.equal(stale.receipt.outcome, "conflict");
  assert.deepEqual((await read(electron.owner)).rows.map(({ name, revision }) => [name, revision]), [["studio", 2], ["spare", 1]]);
  await service.stop();
  const logs = await readFile(f.trace, "utf8");
  assert.equal(logs.includes("hosts.connections.edit"), true);
  assert.equal(electron.replies.some(frame => frame.event?.event === "effort.config_changed"), true);
  const persisted = JSON.parse(await readFile(join(f.home, store), "utf8"));
  assert.equal(persisted.rows.find(row => row.name === "studio").password === replacement, true);
  for (const secret of [f.secret, replacement, otherPassword])
    reportsNoSecret(secret, original, stale, persisted.receipts, electron.replies, rune.replies, electron.diagnostics, rune.diagnostics,
      lost.reason.originalParams, service.logs(), logs);
});

test("the owner compares the revision again after an asynchronous credential probe", short, async t => {
  const f = await fixture(t);
  await f.convert("import");
  const result = await f.run(`
    import assert from "node:assert/strict";
    import { randomUUID } from "node:crypto";
    import { connectionOwner } from ${JSON.stringify(ownerModule)};
    const reached = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const first = connectionOwner(undefined, { async probe() {
      reached.resolve();
      await resume.promise;
      return true;
    } });
    const second = connectionOwner();
    const { ownerId } = first.read();
    const request = { ownerId, name: "studio", expectedRevision: 1 };
    const pending = first.edit({ ...request, requestId: randomUUID(),
      action: { kind: "edit", url: "http://127.0.0.1:12399", credential: { kind: "keep" } } });
    await Promise.race([reached.promise, pending.then(() => { throw Error("Probe did not start"); })]);
    const winner = await second.edit({ ...request, requestId: randomUUID(), action: { kind: "remove" } });
    resume.resolve();
    const loser = await pending;
    assert.equal(winner.receipt.outcome, "committed");
    assert.equal(loser.receipt.outcome, "conflict");
    assert.equal(loser.receipt.revision, winner.receipt.revision);
    assert.equal(first.read().rows[0].url, null);
  `);
  reportsNoSecret(f.secret, result.stdout, result.stderr);
});

test("two private homes bind only their exact committed peers and reconcile only the changed host", short, async t => {
  async function bridge() {
    let expected;
    let echo;
    let calls = 0;
    let authenticated = 0;
    const server = createServer((request, response) => {
      calls++;
      const authorized = expected === undefined ? !request.headers.authorization
        : request.headers.authorization === `Bearer ${expected}`;
      if (!authorized) {
        response.writeHead(403).end();
        return;
      }
      authenticated++;
      if (request.url === "/bridge/events") {
        response.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders();
        return;
      }
      response.setHeader("content-type", "application/json");
      if (request.url === "/bridge/info") {
        response.end(JSON.stringify({ auth: expected !== undefined, methods: ["portfolio", "board"], version: "fixture" }));
      } else if (request.url === "/bridge/board") {
        response.end(JSON.stringify(echo ? { value: echo } : { status: "fixture-ready" }));
      } else {
        response.end("[]");
      }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return {
      url: `http://127.0.0.1:${server.address().port}`,
      change(value) { expected = value; },
      reflect(value) { echo = value; },
      calls: () => calls, authenticated: () => authenticated,
    };
  }

  const [primary, spare, foreign] = await Promise.all([bridge(), bridge(), bridge()]);
  const [a, b] = await Promise.all([fixture(t, primary.url), fixture(t, foreign.url)]);
  primary.change(a.secret);
  foreign.change(b.secret);
  await Promise.all([a.convert("import"), b.convert("import")]);
  const owners = a.start();
  const foreignOwner = b.start();
  const [left, right] = await Promise.all([owners.connect(), foreignOwner.connect()]);
  const { ownerId } = await read(left.owner);
  const second = action(ownerId, { name: "spare", expectedRevision: 0,
    action: { kind: "add", url: spare.url, credential: { kind: "keep" } } });
  assert.equal((await edit(left.owner, second)).receipt.outcome, "committed");

  const [studioSelector, spareSelector] = committedConnections(a.home);
  const [foreignSelector] = committedConnections(b.home);
  assert.notEqual(foreignSelector.ownerId, studioSelector.ownerId);
  assert.equal((await read(right.owner)).ownerId, foreignSelector.ownerId);
  assert.throws(() => openCommittedConnection(studioSelector, { emit() {}, version: "" }, b.home), /committed connection is unavailable/);
  assert.throws(() => openCommittedConnection({ ...studioSelector, revision: 0 }, { emit() {}, version: "" }, a.home), /committed connection is unavailable/);

  let publish;
  const starts = [];
  const stops = [];
  const frames = [];
  const peersByHost = new Map();
  const router = routeHosts({ board: async () => ({}) }, {
    hosts: () => { throw Error("Provisioned paths must not read legacy routes"); },
    subscribe(callback) { publish = callback; return () => {}; },
    committed: {
      list: () => committedConnections(a.home),
      connect(selector, emit) {
        starts.push(selector);
        const peer = openCommittedConnection(selector, { emit, version: "fixture" }, a.home);
        peersByHost.set(selector.name, peer);
        const stop = peer.stop;
        peer.stop = () => { stops.push(selector); stop(); };
        return peer;
      },
    },
  });
  t.after(router.stop);
  router.subscribe(event => frames.push(event));
  assert.deepEqual(starts, [studioSelector, spareSelector]);
  const old = peersByHost.get("studio");
  const sparePeer = peersByHost.get("spare");
  assert.equal((await old.call("board", ["fixture"])).status, "fixture-ready");
  assert.equal(primary.authenticated() > 0, true);
  assert.equal(Object.hasOwn(old, "password"), false);
  primary.reflect(a.secret);
  await assert.rejects(old.call("board", ["fixture"]), { message: "The committed connection is unavailable. Refresh its saved revision." });
  primary.reflect(undefined);

  const keep = action(ownerId, { name: "studio", expectedRevision: 1,
    action: { kind: "edit", url: primary.url, credential: { kind: "keep" } } });
  assert.equal((await edit(left.owner, keep)).receipt.revision, 2);
  const beforeStale = primary.calls();
  await assert.rejects(old.call("board", ["fixture"]), /committed connection is unavailable/);
  assert.equal(primary.calls(), beforeStale);
  publish({ config: true });
  const kept = peersByHost.get("studio");
  assert.notEqual(kept, old);
  assert.equal(peersByHost.get("spare"), sparePeer);
  assert.deepEqual(stops, [studioSelector]);
  assert.equal((await kept.call("board", ["fixture"])).status, "fixture-ready");

  primary.change(undefined);
  const forget = action(ownerId, { name: "studio", expectedRevision: 2,
    action: { kind: "edit", url: primary.url, credential: { kind: "forget" } } });
  assert.equal((await edit(left.owner, forget)).receipt.revision, 3);
  publish({ config: true });
  assert.equal((await peersByHost.get("studio").call("board", ["fixture"])).status, "fixture-ready");
  assert.equal((await read(left.owner)).rows[0].passwordPresent, false);
  assert.equal(peersByHost.get("spare"), sparePeer);

  const remove = action(ownerId, { name: "studio", expectedRevision: 3, action: { kind: "remove" } });
  assert.equal((await edit(left.owner, remove)).receipt.outcome, "committed");
  publish({ config: true });
  assert.deepEqual(starts.map(row => row.name), ["studio", "spare", "studio", "studio"]);
  assert.deepEqual(stops.map(row => row.name), ["studio", "studio", "studio"]);
  assert.deepEqual((await router.handlers.hosts()).map(row => row.name), ["spare"]);

  const remote = openCommittedConnection(foreignSelector, { emit: frame => frames.push(frame), version: "fixture" }, b.home);
  t.after(remote.stop);
  assert.equal((await remote.call("board", ["fixture"])).status, "fixture-ready");
  assert.equal(foreign.authenticated() > 0, true);
  reportsNoSecret(a.secret, frames, await router.handlers.hosts(), kept.status);
  reportsNoSecret(b.secret, frames, remote.status);
  router.stop();
  remote.stop();
  await Promise.all([owners.stop(), foreignOwner.stop()]);
  await Promise.all([a.convert("export"), b.convert("export")]);
  assert.equal(committedConnections(a.home), null);
  assert.equal(committedConnections(b.home), null);
  assert.deepEqual(JSON.parse(await readFile(join(a.home, "burst.json"), "utf8")).hosts, { spare: spare.url });
  assert.equal(JSON.parse(await readFile(join(b.home, "host-passwords.json"), "utf8")).studio === b.secret, true);
});

for (const phase of ["before", "after"]) {
  test(`death ${phase} the owner's single rename preserves the route/credential/receipt boundary`, short, async t => {
    const f = await fixture(t);
    await f.convert("import");
    const readState = `import { connectionOwner } from ${JSON.stringify(ownerModule)}; console.log(JSON.stringify(connectionOwner().read()));`;
    const { ownerId } = JSON.parse((await f.run(readState)).stdout);
    const request = action(ownerId, { name: "studio", expectedRevision: 1, action: { kind: "remove" } });
    // Exercise the production atomic writer at the exact rename using a process-local test barrier.
    const script = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const rename = fs.renameSync;
      const barrier = () => { fs.writeSync(1, "at-rename\\n"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); };
      fs.renameSync = (from, to) => {
        if ("${phase}" === "before") barrier();
        rename(from, to);
        if ("${phase}" === "after") barrier();
      };
      syncBuiltinESMExports();
      const { connectionOwner } = await import(${JSON.stringify(ownerModule)});
      await connectionOwner().edit(${JSON.stringify(request)});
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { cwd: f.home, env: f.env, stdio: ["ignore", "pipe", "ignore"] });
    const exited = once(child, "exit");
    try {
      const [output] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5_000) });
      assert.equal(String(output), "at-rename\n");
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
    const restarted = f.start();
    const { owner } = await restarted.connect();
    const receipt = await lookup(owner, request);
    const row = (await read(owner)).rows[0];
    if (phase === "before") {
      assert.equal(receipt.status, "unknown");
      assert.deepEqual(row, { name: "studio", url: f.initial.hosts.studio, revision: 1, passwordPresent: true });
    } else {
      assert.equal(receipt.receipt.revision, 2);
      assert.deepEqual(row, { name: "studio", url: null, revision: 2, passwordPresent: false });
    }
    reportsNoSecret(f.secret, receipt, row);
    await restarted.stop();
  });
}
