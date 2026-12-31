// The desktop bridge's own handlers answer through the real authenticated HostConnection.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import test from "node:test";
import { openCommittedConnection } from "../../packages/gateway/src/committedConnections.ts";
import { bare } from "../../packages/gateway/src/hostIds.ts";
import { serveBridge } from "../../packages/gateway/src/http.ts";
import { HostConnection } from "../../packages/gateway/src/peers.ts";
import { relay } from "./host-relay.mjs";

const READ = "desktop.folders";
const portfolio = async () => [{ name: "Atlas", effort: true, live: true }];

function listing(label, request) {
  const home = `/Users/${label}`;
  const path = request ?? home;
  return {
    path,
    parent: path === "/" ? null : posix.dirname(path),
    home,
    repo: label === "studio",
    folders: [{ path: posix.join(path, label), name: label, repo: false }],
  };
}

async function owner(t, name, hasFolders = true, privateProjectPeer) {
  const password = `private-fixture-password-${name}`;
  const calls = [];
  const listeners = () => () => {};
  const state = { answer: path => listing(name, path), publicCalls: 0 };
  const handlers = {
    portfolio,
    ...(hasFolders ? { async folders(...args) {
      calls.push(args);
      return state.answer(args[0]);
    } } : {}),
  };
  const server = serveBridge({
    portfolio,
    async folders() {
      state.publicCalls++;
      throw Error("Request escaped the bound owner's surface.");
    },
  }, listeners, undefined, undefined, {
    own: { handlers, subscribe: listeners },
    privateProjectPeer,
    auth: () => ({ password, names: [] }),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { name, password, url: `http://127.0.0.1:${server.address().port}`, calls, state };
}

function reader(t, owner, overrides = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = createInterface({ input: output });
  const frames = [];
  const waiters = new Set();
  const logs = [];
  lines.on("line", line => {
    frames.push(JSON.parse(line));
    for (const wake of waiters) wake();
    waiters.clear();
  });
  const until = async match => {
    for (;;) {
      const frame = frames.find(match);
      if (frame) return frame;
      await new Promise(wake => waiters.add(wake));
    }
  };
  relay({
    config: { name: owner.name, url: owner.url }, password: owner.password, version: "",
    HostConnection, bare, input, output, exit: () => {}, log: message => logs.push(message),
    ...overrides,
  });
  t.after(() => { input.end(); lines.close(); output.end(); });
  let next = 0;
  return {
    frames, logs, until,
    greeted: () => until(frame => frame.link === "up"),
    ask(op, params) {
      const id = ++next;
      input.write(JSON.stringify({ version: 1, id, op, params }) + "\n");
      return until(frame => frame.id === id);
    },
  };
}

test("the advertised desktop read sends the untouched normalized path to its bound owner", { timeout: 5000 }, async t => {
  const studio = await owner(t, "studio");
  const attic = await owner(t, "attic");
  const a = reader(t, studio);
  const b = reader(t, attic);
  await Promise.all([a.greeted(), b.greeted()]);
  const { result: { protocol } } = await a.ask("ping", {});
  assert.ok(protocol.operations.includes(READ));
  assert.ok(!protocol.operations.includes("project.folders"));
  const special = "/Users/fixture/Atlas:100%/leaf@studio";
  assert.deepEqual((await a.ask(READ, { path: special + "/../leaf@studio/" })).result, listing("studio", special));
  assert.deepEqual((await b.ask(READ, { path: special })).result, listing("attic", special));
  assert.deepEqual((await b.ask(READ, { path: null })).result, listing("attic", null));
  assert.deepEqual((await a.ask(READ, { path: "/" })).result, listing("studio", "/"));
  assert.deepEqual(studio.calls, [[special], ["/"]]);
  assert.deepEqual(attic.calls, [[special], [null]]);
  assert.equal(studio.state.publicCalls + attic.state.publicCalls, 0);
});

test("missing or redirected capability discovery refuses a folder read before dispatch", { timeout: 5000 }, async t => {
  const headless = await owner(t, "headless", false);
  const node = reader(t, headless);
  await node.greeted();
  assert.ok(!(await node.ask("ping", {})).result.protocol.operations.includes(READ));
  assert.equal((await node.ask(READ, { path: null })).code, "unsupported_operation");
  const legacy = await owner(t, "legacy");
  const proxy = reader(t, legacy, { options: { fetch: async (url, init) => {
    const response = await fetch(url, init);
    if (String(url).endsWith("/bridge/info")) Object.defineProperty(response, "redirected", { value: true });
    return response;
  } } });
  await proxy.greeted();
  assert.equal((await proxy.ask(READ, { path: null })).code, "unsupported_operation");
  assert.deepEqual([...headless.calls, ...legacy.calls], []);
});

test("the relay validates exact parameters and listing shape and does not disclose auth data", { timeout: 5000 }, async t => {
  const studio = await owner(t, "studio");
  const denied = reader(t, studio, { password: "wrong-fixture-password" });
  await denied.until(frame => frame.connectionStatus?.state === "locked");
  assert.equal((await denied.ask(READ, { path: null })).code, "unsupported_operation");
  const client = reader(t, studio);
  await client.greeted();
  for (const params of [{}, { path: "relative" }, { path: "" }, { path: "/nul\0" },
    { path: 42 }, { path: null, host: "attic" }, { path: null, command: "pwd" }]) {
    assert.equal((await client.ask(READ, params)).code, "invalid_request");
  }
  assert.deepEqual(studio.calls, []);
  for (const corrupt of [
    result => ({ ...result, path: "/different" }),
    result => ({ ...result, parent: "/different" }),
    result => ({ ...result, repo: "true" }),
    result => ({ ...result, folders: [...result.folders, ...result.folders] }),
    result => ({ ...result, folders: [{ name: "nested", path: result.path + "/dir/nested", repo: false }] }),
    result => ({ ...result, folders: [{ name: studio.password, path: result.path + "/" + studio.password, repo: false }] }),
    result => ({ ...result, extra: studio.password }),
  ]) {
    studio.state.answer = path => corrupt(listing("studio", path));
    assert.equal((await client.ask(READ, { path: null })).code, "invalid_reply");
  }
  studio.state.answer = () => { throw Error(studio.password); };
  assert.equal((await client.ask(READ, { path: null })).code, "host_failed");
  assert.equal(JSON.stringify([client.frames, client.logs, denied.frames, denied.logs]).includes(studio.password), false);
});

test("the folder request refuses redirects and discards an answer from a retired route", { timeout: 5000 }, async t => {
  const studio = await owner(t, "studio");
  let redirectsRejected = false;
  const redirect = reader(t, studio, { options: { fetch: (url, init) => {
    if (String(url).endsWith("/bridge/folders")) {
      redirectsRejected = init.redirect === "error";
      throw Error("Fixture redirect");
    }
    return fetch(url, init);
  } } });
  await redirect.greeted();
  assert.equal((await redirect.ask(READ, { path: null })).code, "host_failed");
  assert.equal(redirectsRejected, true);
  let revisionMatches = true;
  const client = reader(t, studio, { folderRouteCurrent: () => revisionMatches });
  await client.greeted();
  let entered, finish;
  const enteredRead = new Promise(resolve => { entered = resolve; });
  studio.state.answer = () => {
    entered();
    return new Promise(resolve => { finish = resolve; });
  };
  const pending = client.ask(READ, { path: null });
  await enteredRead;
  revisionMatches = false;
  finish(listing("studio", null));
  assert.equal((await pending).code, "unavailable");
  assert.equal((await client.ask(READ, { path: null })).code, "unavailable");
  assert.deepEqual(studio.calls, [[null]]);
});

test("the committed owner retires a folder read on revision change", { timeout: 5000 }, async t => {
  const studio = await owner(t, "studio");
  const home = mkdtempSync(join(tmpdir(), "effort-folders-owner-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const ownerId = "00000000-0000-4000-8000-000000000001";
  const store = revision => writeFileSync(join(home, "host-connections.v1.json"), JSON.stringify({
    version: 1,
    ownerId,
    rows: [{ name: "studio", revision, url: studio.url, password: studio.password }],
  }), { mode: 0o600 });
  store(1);
  const client = reader(t, studio, {
    config: { name: "studio" },
    password: undefined,
    connect: (_route, options) => openCommittedConnection({ name: "studio", ownerId, revision: 1 }, options, home),
  });
  await client.greeted();
  let entered, finish;
  const enteredRead = new Promise(resolve => { entered = resolve; });
  studio.state.answer = () => {
    entered();
    return new Promise(resolve => { finish = resolve; });
  };
  const pending = client.ask(READ, { path: null });
  await enteredRead;
  store(2);
  finish(listing("studio", null));
  const retired = await pending;
  assert.equal(retired.code, "host_failed");
  assert.equal(retired.result, undefined);
  assert.equal((await client.ask(READ, { path: null })).result, undefined);
  assert.deepEqual(studio.calls, [[null]]);
  assert.ok(!JSON.stringify([client.frames, client.logs]).includes(studio.password));
});

test("the owner surface still requires authorized Host, Origin and bridge credentials", { timeout: 5000 }, async t => {
  const studio = await owner(t, "studio");
  const ask = headers => new Promise((resolve, reject) => {
    // fetch may replace a supplied Host header. Exercise the actual bytes on loopback.
    const call = request(`${studio.url}/bridge/folders`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-effort-via": "1", ...headers },
    }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    call.on("error", reject);
    call.end("[null]");
  });
  assert.equal(await ask({}), 401);
  const authorization = `Bearer ${studio.password}`;
  assert.equal(await ask({ authorization, origin: "https://outside.invalid" }), 403);
  assert.equal(await ask({ authorization, host: "outside.invalid" }), 403);
  assert.deepEqual(studio.calls, []);
});

// Exercise the real authenticated desktop listener and HostConnection together. A failed
// transport after dispatch must lead to a receipt read, never a second lead launch.
const inspect = "project.inspect", launch = "project.lead.open", lookup = "provisioning.lookup";
const checkout = "/home/fixture/A @B", root = "/home/fixture";
const requestId = "rune-" + "a".repeat(32);
const selection = { host: "studio", checkout };
const projectKey = host => JSON.stringify([host, root]);
const lead = { ...selection, expectedProject: projectKey("studio"), requestId };
const complete = { operation: launch, requestId, phase: "complete",
  effort: { name: "Atlas", host: "local", orchestrator: "block:001", path: root, session: "Atlas" } };

function projectFixture() {
  const calls = [];
  const state = { calls, receipt: complete, current: true };
  const handlers = {
    async privateProjectInspect(args) {
      calls.push([inspect, args]);
      return { host: "local", key: projectKey("local"), root, selected: checkout, name: "fixture", known: null };
    },
    async privateProjectLeadOpen(args) { calls.push([launch, args]); return state.receipt; },
    async privateProvisioningLookup(args) { calls.push([lookup, args]); return state.receipt; },
  };
  state.peer = { available: async () => state.current, handlers };
  return state;
}

test("a lost remote lead response recovers by original request on the exact peer once", { timeout: 5000 }, async t => {
  const state = projectFixture();
  const studio = await owner(t, "studio", true, state.peer);
  const client = reader(t, studio, { options: { fetch: async (url, init) => {
    const result = await fetch(url, init);
    if (url.endsWith("/privateProjectLeadOpen")) {
      assert.equal(init.redirect, "error");
      await result.text();
      throw Error("reply dropped");
    }
    return result;
  } } });
  await client.greeted();
  const ping = (await client.ask("ping", {})).result;
  assert.match(ping.projectOwner, /^[a-f0-9]{64}$/);
  for (const op of [inspect, launch, lookup]) assert(ping.protocol.operations.includes(op));
  const project = await client.ask(inspect, selection);
  assert.deepEqual(project.result, { host: "studio", key: projectKey("studio"), root, selected: checkout });
  for (const invalid of [{ agent: "other" }, { host: "attic" }, { checkout: "/a/../b" },
    { expectedProject: projectKey("local") }, { requestId: "wrong" }, { effort: "other" }])
    assert.equal((await client.ask(launch, { ...lead, ...invalid })).code, "invalid_request");
  assert.equal((await client.ask(lookup, lead)).code, "invalid_request");
  assert.equal((await client.ask(launch, lead)).code, "host_failed");
  const recovered = await client.ask(lookup, { requestId });
  assert.deepEqual(recovered.result, { operation: launch, phase: "complete", requestId,
    effort: { name: "Atlas", host: "studio", orchestrator: "block:001" } });
  assert.deepEqual(state.calls, [
    [inspect, { host: "local", checkout }],
    [launch, { host: "local", checkout, requestId, expectedProject: projectKey("local") }],
    [lookup, { requestId }],
  ]);
  state.receipt = null;
  assert.equal((await client.ask(lookup, { requestId })).result, null);
  for (const invalid of [{ operation: "effort.init" }, { requestId: "other" },
    { effort: { ...complete.effort, host: "attic" } }, { phase: "unknown" }]) {
    state.receipt = { ...complete, ...invalid };
    assert.equal((await client.ask(lookup, { requestId })).code, "host_failed");
  }
  state.receipt = { operation: launch, phase: "uncertain", requestId, message: studio.password };
  assert.equal((await client.ask(lookup, { requestId })).result.phase, "uncertain");
  assert.ok(!JSON.stringify([client.frames, client.logs]).includes(studio.password));
  assert.equal(studio.state.publicCalls, 0);
});

test("a lost lookup reply is not reported as the owner's own error", { timeout: 5000 }, async t => {
  const state = projectFixture();
  const studio = await owner(t, "studio", true, state.peer);
  let drop = true;
  const client = reader(t, studio, { options: { fetch: async (url, init) => {
    const result = await fetch(url, init);
    if (!drop || !url.endsWith("/privateProvisioningLookup")) return result;
    await result.text();
    throw Error("reply dropped");
  } } });
  await client.greeted();
  await client.ask("ping", {});
  assert.equal((await client.ask(lookup, { requestId })).code, "unavailable");
  drop = false;
  state.current = false;
  assert.equal((await client.ask(lookup, { requestId })).code, "unavailable");
  state.current = true;
  state.peer.handlers.privateProvisioningLookup = async () => { throw Error("Unreadable receipt"); };
  assert.equal((await client.ask(lookup, { requestId })).code, "host_failed");
});

test("no launch on legacy discovery, a changed route or a redirected peer", { timeout: 5000 }, async t => {
  const state = projectFixture();
  const studio = await owner(t, "studio", true, state.peer);
  const attic = await owner(t, "attic");
  let current = true;
  const retired = reader(t, studio, { folderRouteCurrent: () => current });
  const legacy = reader(t, attic);
  const redirected = reader(t, studio, { options: { fetch: async (url, init) => {
    const response = await fetch(url, init);
    if (url.endsWith("/bridge/info")) Object.defineProperty(response, "redirected", { value: true });
    return response;
  } } });
  await Promise.all([retired.greeted(), legacy.greeted(), redirected.greeted()]);
  assert((await retired.ask("ping", {})).result.projectOwner);
  current = false;
  for (const client of [legacy, retired, redirected]) {
    const { result } = await client.ask("ping", {});
    assert.equal(result.projectOwner, undefined);
    assert(!result.protocol.operations.includes(launch));
    assert.equal((await client.ask(launch, lead)).code, "unsupported_operation");
  }
  assert.deepEqual(state.calls, []);
});

test("a committed peer revision pins discovery, dispatch and receipt lookup to one owner", { timeout: 5000 }, async t => {
  const { privateProjectPeer } = await import("../../packages/gateway/src/privateProjectPeer.ts");
  const home = mkdtempSync(join(tmpdir(), "effort-peer-project-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const ownerId = "00000000-0000-4000-8000-000000000002";
  const requests = [];
  const operations = [inspect, launch, lookup];
  const peer = privateProjectPeer(async () => ({
    runtime: "typescript", version: 1, operations, assertCurrent() {},
    async requestEngine(op, params) {
      requests.push([op, params]);
      if (op === inspect)
        return { host: "local", key: projectKey("local"), root, selected: checkout, known: null, name: "fixture" };
      if (op === launch) {
        // The owner finished but the stored destination changed before the response arrived.
        store(2);
        return complete;
      }
      throw Error("Retired receipt access");
    },
  }));
  const studio = await owner(t, "studio", true, peer);
  function store(revision) {
    writeFileSync(join(home, "host-connections.v1.json"), JSON.stringify({
      version: 1, ownerId, rows: [{ name: "studio", revision, url: studio.url, password: studio.password }],
    }), { mode: 0o600 });
  }
  async function connect(revision) {
    const selector = { ownerId, revision };
    const client = reader(t, studio, {
      config: { name: "studio" }, selector, password: undefined,
      connect: (_route, options) => openCommittedConnection({ name: "studio", ...selector }, options, home),
    });
    await client.greeted();
    return { client, identity: (await client.ask("ping", {})).result.projectOwner };
  }
  store(1);
  const original = await connect(1);
  assert.match(original.identity, /^[a-f0-9]{64}$/);
  assert.equal((await connect(1)).identity, original.identity);
  assert.equal((await original.client.ask(inspect, selection)).result.key, projectKey("studio"));
  assert.equal((await original.client.ask(launch, lead)).code, "host_failed");
  assert.equal((await original.client.ask(lookup, { requestId })).code, "unavailable");
  const changed = await connect(2);
  assert.match(changed.identity, /^[a-f0-9]{64}$/);
  assert.notEqual(changed.identity, original.identity);
  assert.deepEqual(requests, [
    [inspect, { host: "local", checkout }],
    [launch, { host: "local", checkout, expectedProject: projectKey("local"), requestId }],
  ]);
  assert.ok(!JSON.stringify(original.client.frames).includes(studio.password));
});
