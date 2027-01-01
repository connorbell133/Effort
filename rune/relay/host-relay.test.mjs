// Two disposable owners with namesakes, each a loopback bridge with its own password, read through
// the real HostConnection. No Effort, Rex, credential store or fixed port.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import test from "node:test";
import { HostConnection } from "../../packages/gateway/src/peers.ts";
import { openCommittedConnection } from "../../packages/gateway/src/committedConnections.ts";
import { bare } from "../../packages/gateway/src/hostIds.ts";
import { serveBridge } from "../../packages/gateway/src/http.ts";
import { namingUnavailable, PENDING } from "../../packages/gateway/src/bridgePolicy.ts";
import { relay } from "./host-relay.mjs";

// The gateway's handlers import the SDK by name; from the checkout that is `build:client`'s output.
registerHooks({
  resolve: (specifier, context, next) => specifier === "@effort/client-ts"
    ? { url: new URL("../../packages/client-ts/dist/index.js", import.meta.url).href, shortCircuit: true }
    : next(specifier, context),
});
const { browserSdkHandlers } = await import("../../packages/gateway/src/browserOperations.ts");

// Each owner is the gateway's own HTTP bridge and its own `send` handler over a fake engine client.
async function owner(label, info = {}) {
  const password = `secret-${label}`;
  const calls = [];
  const state = { send: { status: "delivered" }, slice: null, methods: null };
  const client = {
    ready: () => true,
    async requestEngine(op, params) {
      assert.equal(op, "block.send");
      calls.push(["send", params.effort, params.block, params.text]);
      if (state.send instanceof Error) throw state.send;
      return state.send;
    },
  };
  const { handlers: real } = browserSdkHandlers(client, () => {}, {});
  const record = (method, result) => async (...args) => (calls.push([method, ...args]), result(...args));
  const handlers = {
    send: (...args) => real.send(...args),
    portfolio: record("portfolio", () => [{ name: "Atlas", effort: true, live: true }]),
    board: record("board", effort => ({ host: "local", name: effort, by: label })),
    transcriptSlice: record("transcriptSlice", async () => {
      await state.slice;
      return { messages: [{ id: "m", role: "user", text: `${label} mail@${label}` }] };
    }),
    capture: record("capture", () => "screen"),
    archived: record("archived", effort => [{ id: "block:a", name: `${label} ${effort}`, closedAt: "2026-12-13T10:00:00.000Z", prs: [] }]),
    diff: record("diff", () => ({ source: "checkout", base: null, branch: label, files: [], note: null })),
  };
  const listeners = new Set();
  const server = serveBridge(handlers, listener => (listeners.add(listener), () => listeners.delete(listener)), undefined, undefined, {
    info: { version: "0.1.4", boardRevisions: true, ...info },
    auth: () => ({ password, names: [] }),
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  return {
    calls,
    state,
    handlers,
    password,
    url: `http://127.0.0.1:${server.address().port}`,
    push: event => listeners.forEach(listener => listener(event)),
    drop: () => server.closeAllConnections(),
    close: () => (server.closeAllConnections(), server.close()),
  };
}

function start(name, host, password = host.password, committedOptions = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const frames = [];
  const logs = [];
  const waiting = [];
  let exited;
  const gone = new Promise(done => (exited = done));
  createInterface({ input: output }).on("line", line => {
    frames.push(JSON.parse(line));
    waiting.splice(0).forEach(wake => wake());
  });
  relay({
    config: { name, url: host.url }, password, version: "0.1.4", HostConnection, bare, input, output,
    exit: () => exited(), log: message => logs.push(message), options: { retryMs: [10] },
    ...committedOptions,
  });
  const until = async match => {
    for (;;) {
      const found = frames.find(match);
      if (found) return found;
      await new Promise(wake => waiting.push(wake));
    }
  };
  let last = 1;
  return {
    frames, logs, gone, until,
    greeted: () => until(f => f.link === "up"),
    check: () => input.write('{"connectionCheck":true}\n'),
    ask(op, params, privateFields = {}) {
      const id = ++last;
      input.write(JSON.stringify({ version: 1, id, op, params, ...privateFields }) + "\n");
      return until(f => f.id === id);
    },
    end: () => input.end(),
  };
}

const sends = host => host.calls.filter(([method]) => method === "send");

test("namesakes stay on their own owner, with ids and text as the owner wrote them", { timeout: 5000 }, async t => {
  const [studio, attic] = [await owner("studio"), await owner("attic")];
  t.after(() => (studio.close(), attic.close()));
  const a = start("studio", studio);
  const b = start("attic", attic);
  t.after(() => (a.end(), b.end()));
  await Promise.all([a.greeted(), b.greeted()]);

  assert.equal((await a.ask("board", { effort: "Atlas" })).result.by, "studio");
  const slice = await b.ask("transcript.slice", { effort: "Atlas", block: "block:a", query: { limit: 100 } });
  assert.equal(slice.result.messages[0].text, "attic mail@attic");
  assert.deepEqual((await a.ask("block.send", { effort: "Atlas", block: "block:a", text: "go" })).result, { status: "delivered" });
  assert.deepEqual(sends(studio), [["send", "Atlas", "block:a", "go"]]);
  assert.deepEqual(sends(attic), []);
  assert.equal((await a.ask("settings.set", {})).code, "unsupported_operation");
  // Each archive is the named host's own: the namesake block on the other host is never read in its place.
  assert.equal((await b.ask("archived", { effort: "Atlas" })).result[0].name, "attic Atlas");
  assert.deepEqual(attic.calls.filter(([method]) => method === "archived"), [["archived", "Atlas"]]);
  assert.equal(studio.calls.some(([method]) => method === "archived"), false);

  // The owner's events come back under the names Rune asked by.
  attic.push({ patch: { effort: "Atlas", block: "block:a", fields: {} } });
  attic.push({ block: "block:a" });
  assert.deepEqual((await b.until(f => f.patch)).patch, { effort: "Atlas", block: "block:a", fields: {} });
  assert.deepEqual((await b.until(f => f.event)).event, { event: "transcript.changed", effort: "Atlas", block: "block:a" });
  assert.equal(a.frames.some(f => f.patch || f.event), false);
});

test("private Setup reads A-B-A on exact committed peers, reject stale selectors, and omit remote actions", { timeout: 5000 }, async t => {
  const [studio, attic, old] = [await owner("studio"), await owner("attic"), await owner("old")];
  const home = mkdtempSync(join(tmpdir(), "rune setup peer "));
  t.after(() => (studio.close(), attic.close(), old.close(), rmSync(home, { recursive: true, force: true })));
  const ownerId = randomUUID();
  const rows = [
    { name: "studio", revision: 1, url: studio.url, password: studio.password },
    { name: "attic", revision: 1, url: attic.url, password: attic.password },
    { name: "old", revision: 1, url: old.url, password: old.password },
  ];
  const save = () => writeFileSync(join(home, "host-connections.v1.json"),
    JSON.stringify({ version: 1, ownerId, rows }), { mode: 0o600 });
  save();
  let serial = 0;
  for (const [label, host] of [["studio", studio], ["attic", attic]]) {
    host.handlers.setupStatus = async (...args) => {
      host.calls.push(["setupStatus", ...args]);
      return { checkedAt: "2026-12-13T10:00:00.000Z", items: [{
        id: "rex", label: label + " Rex", state: "ready", detail: label + " checked",
        evidence: label + " " + ++serial, required: true,
        action: { label: "Copy", command: "synthetic command" },
      }], canManageLinearKey: true, canOpenSetupTerminal: true, linearSource: "none", engineRefreshPending: false };
    };
  }
  const committed = (name, host) => start(name, host, undefined, {
    committed: true,
    connect: (_route, options) => openCommittedConnection({ ownerId, name, revision: 1 }, options, home),
  });
  const a = committed("studio", studio);
  const b = committed("attic", attic);
  const c = committed("old", old);
  const legacy = start("studio", studio);
  t.after(() => (a.end(), b.end(), c.end(), legacy.end()));
  await Promise.all([a.greeted(), b.greeted(), c.greeted(), legacy.greeted()]);
  for (const link of [a, b]) assert.equal((await link.ask("ping")).result.peerSetupStatus, true);
  assert.equal((await c.ask("ping")).result.peerSetupStatus, false);
  assert.equal((await c.ask("peer.setup.read", {})).code, "unsupported_operation");
  assert.equal((await legacy.ask("ping")).result.peerSetupStatus, false);
  assert.equal((await legacy.ask("peer.setup.read", {})).code, "unsupported_operation");
  const read = async (link, label, evidence) => {
    const { result } = await link.ask("peer.setup.read", {});
    assert.deepEqual(result, { items: [{ id: "rex", label: label + " Rex", state: "ready",
      detail: label + " checked", evidence, required: true }] });
  };
  await read(a, "studio", "studio 1");
  await read(b, "attic", "attic 2");
  await read(a, "studio", "studio 3");
  assert.deepEqual(studio.calls.filter(c => c[0] === "setupStatus"), [["setupStatus", false], ["setupStatus", false]]);
  assert.deepEqual(attic.calls.filter(c => c[0] === "setupStatus"), [["setupStatus", false]]);
  assert.equal(old.calls.some(c => c[0] === "setupStatus"), false);
  assert.equal((await a.ask("peer.setup.read", { explicit: true })).code, "invalid_request");
  // A response from the old revision can arrive after the owner replaces it.
  const setup = studio.handlers.setupStatus;
  let started, finish;
  const dispatched = new Promise(resolve => { started = resolve; });
  const held = new Promise(resolve => { finish = resolve; });
  studio.handlers.setupStatus = async (...args) => {
    const answer = await setup(...args);
    started();
    await held;
    return answer;
  };
  const late = a.ask("peer.setup.read", {});
  await dispatched;
  rows[0].revision = 2;
  save();
  finish();
  assert.equal((await late).code, "host_failed");
  assert.equal((await a.ask("peer.setup.read", {})).code, "host_failed");
  assert.equal(studio.calls.filter(c => c[0] === "setupStatus").length, 3);
  assert.ok(!JSON.stringify([a.frames, b.frames, c.frames, a.logs]).includes(studio.password));
});

test("changes are read from the named host's bridge and wrapped as the engine answers them", { timeout: 5000 }, async t => {
  const [studio, attic] = [await owner("studio"), await owner("attic")];
  t.after(() => (studio.close(), attic.close()));
  const a = start("studio", studio);
  t.after(a.end);
  await a.greeted();
  const answer = await a.ask("block.diff", { effort: "Atlas", block: "block:a" });
  assert.deepEqual(answer.result, { status: "ready", diff: { source: "checkout", base: null, branch: "studio", files: [], note: null } });
  await a.ask("block.diff", { effort: "Atlas", block: "block:a", recorded: true });
  assert.deepEqual(studio.calls.filter(([method]) => method === "diff"),
    [["diff", "Atlas", "block:a", false], ["diff", "Atlas", "block:a", true]]);
  assert.equal(attic.calls.length, 0);
});

test("only the bridge's positive answer is delivered; everything else is reported once", { timeout: 5000 }, async t => {
  const studio = await owner("studio");
  t.after(studio.close);
  const a = start("studio", studio);
  t.after(a.end);
  await a.greeted();
  const send = text => a.ask("block.send", { effort: "Atlas", block: "block:a", text });

  assert.deepEqual((await send("delivered")).result, { status: "delivered" });
  // The engine's other outcomes, a busy refusal, and a reply that quotes a secret: none is delivery.
  const unconfirmed = {
    unknown: { status: "unknown", message: studio.password },
    timeout: { status: "timeout", message: "waited" },
    busy: Object.assign(Error(`busy ${studio.password}`), { name: "EngineError", code: "busy" }),
  };
  for (const [text, outcome] of Object.entries(unconfirmed)) {
    studio.state.send = outcome;
    const reply = await send(text);
    assert.deepEqual([reply.code, reply.result], ["host_failed", undefined], text);
  }
  // The owner's own reason arrives in its words, and still is not a refusal: its bridge does not say which it was.
  studio.state.send = Object.assign(Error("The block is no longer in Atlas."), { name: "EngineError", code: "operation_failed" });
  assert.deepEqual(await send("reason").then(({ code, error }) => [code, error]), ["host_failed", "The block is no longer in Atlas."]);
  assert.equal(a.logs.some(line => line.includes("no longer in Atlas")), false);
  // Refused before the engine, by the bridge's input check or the engine's: known not to have run.
  assert.equal((await a.ask("block.send", { effort: "Atlas", block: "not a block", text: "x" })).code, "invalid_request");
  studio.state.send = Object.assign(Error("no such field"), { name: "EngineError", code: "invalid_request" });
  assert.equal((await send("invalid")).code, "invalid_request");
  // Not dispatched: the bridge answers 202, which the connection alone would read as an empty success.
  const real = studio.handlers.send;
  studio.handlers.send = async () => PENDING;
  assert.equal((await send("pending")).code, "host_failed");
  // A lost acknowledgment: the engine took it, the connection broke before the answer.
  studio.handlers.send = async (...args) => (await real(...args), studio.drop(), new Promise(() => {}));
  studio.state.send = { status: "delivered" };
  void send("lost");
  await a.gone;

  assert.deepEqual(sends(studio).map(call => call[3]), ["delivered", "unknown", "timeout", "busy", "reason", "invalid", "lost"]);
  assert.equal(a.frames.filter(f => f.result?.status === "delivered").length, 1);
  assert.equal(JSON.stringify([a.frames, a.logs]).includes(studio.password), false);
});

test("a host is offered only what its bridge lists", { timeout: 5000 }, async t => {
  const studio = await owner("studio");
  t.after(studio.close);
  delete studio.handlers.send;
  const a = start("studio", studio);
  t.after(a.end);
  await a.greeted();
  const { result } = await a.ask("ping");
  assert.deepEqual(result.protocol.operations, ["portfolio", "board", "transcript.slice", "screen", "block.diff", "archived"]);
  delete studio.handlers.archived;
  const b = start("studio", studio);
  t.after(b.end);
  await b.greeted();
  assert.equal((await b.ask("ping")).result.protocol.operations.includes("archived"), false);
  // Rune does not ask a host for what it was not offered; asked anyway, the read fails and reaches no handler.
  assert.equal((await b.ask("archived", { effort: "Atlas" })).code, "host_failed");
  assert.equal(studio.calls.some(([method]) => method === "archived"), false);
});

test("a verdict reaches its own host's reviewAction once, as shown, and only a bridge that lists it offers one", { timeout: 5000 }, async t => {
  const [studio, attic] = [await owner("studio"), await owner("attic")];
  t.after(() => (studio.close(), attic.close()));
  let outcome = "rejected Worker A";
  studio.handlers.reviewAction = async (...args) => {
    studio.calls.push(["reviewAction", ...args]);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  const a = start("studio", studio);
  const b = start("attic", attic);
  t.after(() => (a.end(), b.end()));
  await Promise.all([a.greeted(), b.greeted()]);
  const offered = async relay => (await relay.ask("ping")).result.protocol.operations.filter(op => op.startsWith("verdict."));
  assert.deepEqual(await offered(a), ["verdict.accept", "verdict.reject"]);
  assert.deepEqual(await offered(b), []);

  const exact = { block: "block:a", text: "No tests", expectedRound: 3, expectedCheckout: "/work/atlas", expectedDone: "2026-12-16T09:00:00Z" };
  const verdict = (op = "verdict.reject") => a.ask(op, { effort: "Atlas", by: "app", ...exact });
  assert.equal((await verdict()).result, "rejected Worker A");
  assert.deepEqual(studio.calls.filter(([m]) => m === "reviewAction"), [["reviewAction", "Atlas", { op: "verdict.reject", ...exact }]]);
  // No answer that is not the owner's own words is a recorded verdict, and none is asked again.
  for (const [answer, code] of [
    [{ status: "delivered" }, "host_failed"],
    [PENDING, "unavailable"],
    [engineError("operation_failed", "Rex did not confirm the rejection."), "host_failed"],
    // A definite refusal keeps its own code, so Rune does not call it unconfirmed.
    [engineError("invalid_request", "Worker A's checkout changed. Check the Board and try again."), "invalid_request"],
  ]) {
    outcome = answer;
    const reply = await verdict("verdict.accept");
    assert.deepEqual([reply.code, reply.result], [code, undefined]);
    if (answer instanceof Error) assert.equal(reply.error, answer.message);
  }
  assert.equal(studio.calls.filter(([m]) => m === "reviewAction").length, 5);
});

// The owner's own gateway handlers for `methods`, over an engine that records what it is asked.
function engine(host, methods, answer) {
  const asked = [];
  const { handlers } = browserSdkHandlers({
    ready: () => true,
    async requestEngine(op, params) {
      asked.push([op, params]);
      const result = await answer(op, params);
      if (result instanceof Error) throw result;
      return result;
    },
  }, () => {}, {});
  // Named by cause, as both bridges serve them.
  const served = namingUnavailable(handlers, () => "ready");
  for (const method of methods) host.handlers[method] = served[method];
  return asked;
}
const engineError = (code, message) => Object.assign(Error(message), { name: "EngineError", code });
const REQUEST = `rune-${"a".repeat(32)}`;

test("a burst is checked, launched and looked up on its own host, once", { timeout: 5000 }, async t => {
  const [studio, attic] = [await owner("studio"), await owner("attic")];
  t.after(() => (studio.close(), attic.close()));
  const methods = ["profiles", "burstCheck", "burst", "operationLookup"];
  const receipt = { phase: "started", effort: "Atlas", requestId: REQUEST, block: "block:new", name: "Fix" };
  let create = receipt;
  let found = null;
  const asked = engine(studio, methods, op => ({
    profiles: [{ name: "claude" }], "burst.check": { skills: [] }, "burst.create": create, "operation.lookup": found })[op]);
  const elsewhere = engine(attic, methods, () => assert.fail("the other host was asked"));
  const [a, b] = [start("studio", studio), start("attic", attic)];
  t.after(() => (a.end(), b.end()));
  await Promise.all([a.greeted(), b.greeted()]);
  const offered = (await a.ask("ping")).result.protocol.operations;
  for (const op of ["profiles", "burst.check", "burst.create", "operation.lookup"]) assert.ok(offered.includes(op), op);

  const spec = { effort: "Atlas", profile: "claude", after: "block:old", skills: ["tdd"] };
  assert.deepEqual((await a.ask("profiles", { effort: "Atlas" })).result, [{ name: "claude" }]);
  assert.deepEqual((await a.ask("burst.check", spec)).result, { skills: [] });
  const launch = { ...spec, task: "Fix the private thing", requestId: REQUEST };
  assert.deepEqual((await a.ask("burst.create", launch)).result, receipt);
  // JSON drops the options left unset.
  assert.deepEqual(JSON.parse(JSON.stringify(asked)), [
    ["profiles", { effort: "Atlas" }], ["burst.check", spec], ["burst.create", launch]]);

  // No receipt is an answer; one whose reply never came is not, and neither is a bridge still starting.
  const lookup = () => a.ask("operation.lookup", { effort: "Atlas", requestId: REQUEST });
  assert.deepEqual(await lookup().then(f => [f.code, f.result]), [undefined, null]);
  found = { operation: "burst.create", host: "studio.lan", effort: "Atlas", requestId: REQUEST, result: receipt };
  assert.deepEqual((await lookup()).result, found);
  found = engineError("operation_failed", "The receipt is damaged.");
  assert.deepEqual(await lookup().then(f => [f.code, f.error]), ["host_failed", "The receipt is damaged."]);
  studio.handlers.operationLookup = async () => PENDING;
  assert.deepEqual(await lookup().then(f => [f.code, f.result]), ["unavailable", undefined]);

  // The owner lost its own engine's reply: unconfirmed, never a receipt that says so.
  create = engineError("disconnected_after_dispatch", "gone");
  assert.equal((await a.ask("burst.create", launch)).code, "host_failed");
  // Input the owner refuses never ran, and says why.
  const refused = await a.ask("burst.create", { ...launch, skills: "tdd" });
  assert.deepEqual([refused.code, refused.error], ["invalid_request", "Invalid parameters for burst."]);
  assert.equal(asked.filter(([op]) => op === "burst.create").length, 2);
  assert.deepEqual(elsewhere, []);
  assert.equal(a.logs.some(line => line.includes("private thing")), false);
});

test("a launch whose host goes away ends the relay unanswered and is not sent again or elsewhere", { timeout: 5000 }, async t => {
  const [studio, attic] = [await owner("studio"), await owner("attic")];
  t.after(() => (studio.close(), attic.close()));
  const launches = [];
  for (const host of [studio, attic]) {
    host.handlers.operationLookup = async () => null;
    host.handlers.burst = async () => (launches.push(host === studio), host.drop(), new Promise(() => {}));
  }
  const [a, b] = [start("studio", studio), start("attic", attic)];
  t.after(() => (a.end(), b.end()));
  await Promise.all([a.greeted(), b.greeted()]);
  void a.ask("burst.create", { effort: "Atlas", profile: "claude", task: "x", requestId: REQUEST });
  await a.gone;
  const again = start("studio", studio);
  t.after(again.end);
  await again.greeted();
  await again.ask("ping");
  assert.deepEqual(launches, [true]);
  assert.equal(a.frames.some(f => f.result?.phase), false);
});

test("upkeep previews and applies the whole effort or exactly one worker, as asked", { timeout: 5000 }, async t => {
  const [studio, older] = [await owner("studio", { exactUpkeep: true }), await owner("older")];
  t.after(() => (studio.close(), older.close()));
  const preview = { lines: ["would retire Later"], resources: [{ id: "a".repeat(64), fingerprint: "b".repeat(64), label: "Later" }] };
  let applied = { lines: ["retired Later"], resources: [{ id: "a".repeat(64), label: "Later", status: "applied" }] };
  const answer = op => op === "upkeep.preview" ? preview : applied;
  const asked = engine(studio, ["upkeepPreview", "upkeepApply"], answer);
  const old = engine(older, ["upkeepPreview", "upkeepApply"], answer);
  const [a, b] = [start("studio", studio), start("older", older)];
  t.after(() => (a.end(), b.end()));
  await Promise.all([a.greeted(), b.greeted()]);
  assert.equal((await a.ask("ping")).result.exactUpkeep, true);
  assert.equal((await b.ask("ping")).result.exactUpkeep, false);

  const expected = [{ id: "a".repeat(64), fingerprint: "b".repeat(64) }];
  const exact = { effort: "Atlas", action: "retire", block: "block:later", exactBlock: true };
  assert.deepEqual((await a.ask("upkeep.preview", { effort: "Atlas", action: "close" })).result, preview);
  assert.deepEqual((await a.ask("upkeep.apply", { effort: "Atlas", action: "sweep", expected, skip: ["/work/keep"] })).result, applied);
  assert.deepEqual((await a.ask("upkeep.preview", exact)).result, preview);
  assert.deepEqual((await a.ask("upkeep.apply", { ...exact, expected })).result, applied);
  assert.deepEqual(asked, [
    ["upkeep.preview", { effort: "Atlas", action: "close" }],
    ["upkeep.apply", { effort: "Atlas", action: "sweep", expected, skip: ["/work/keep"] }],
    ["upkeep.preview", exact],
    ["upkeep.apply", { ...exact, expected }],
  ]);

  // One worker is never widened to every finished one: not by an older bridge, nor by half a selection.
  for (const op of ["upkeep.preview", "upkeep.apply"]) {
    assert.equal((await b.ask(op, { ...exact, expected })).code, "unsupported_operation", op);
    for (const part of [{ exactBlock: undefined }, { block: undefined }, { action: "close" }, { finishedOnly: true }])
      assert.equal((await a.ask(op, { ...exact, expected, ...part })).code, "invalid_request", op);
  }
  assert.equal(asked.length, 4);
  assert.deepEqual(old, []);
  assert.equal((await b.ask("upkeep.apply", { effort: "Atlas", action: "close", expected })).result.lines[0], "retired Later");

  // The owner's reason is shown but not logged, and never with the password in it.
  applied = engineError("operation_failed", "Another upkeep of Atlas is running.");
  const failed = await a.ask("upkeep.apply", { effort: "Atlas", action: "sweep", expected });
  assert.deepEqual([failed.code, failed.error], ["host_failed", "Another upkeep of Atlas is running."]);
  applied = engineError("operation_failed", `token ${studio.password}`);
  assert.equal((await a.ask("upkeep.apply", { effort: "Atlas", action: "sweep", expected })).error, "studio did not confirm upkeep.apply.");
  assert.equal(JSON.stringify(a.logs).includes("Another upkeep"), false);
  assert.equal(JSON.stringify([a.frames, a.logs]).includes(studio.password), false);
});

test("a write, and a read that decides one, is not carried on to where a host redirects it", { timeout: 5000 }, async t => {
  const studio = await owner("studio");
  t.after(studio.close);
  const methods = ["upkeepApply", "upkeepPreview", "burstCheck", "operationLookup"];
  for (const method of methods) studio.handlers[method] = async () => ({});
  const redirected = (url, init) => {
    const method = String(url).split("/bridge/")[1];
    return fetch(methods.includes(method) ? `${proxy}/bridge/${method}` : url, init);
  };
  const reached = [];
  const server = createServer((req, res) => (reached.push(req.url), req.url === "/elsewhere"
    ? res.end("null") : res.writeHead(307, { location: "/elsewhere" }).end()));
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const proxy = `http://127.0.0.1:${server.address().port}`;
  const a = start("studio", studio, studio.password, { options: { retryMs: [10], fetch: redirected } });
  t.after(a.end);
  await a.greeted();
  // Another server's `null` would read as "no receipt", and offer the launch again.
  const lookup = await a.ask("operation.lookup", { effort: "Atlas", requestId: REQUEST });
  assert.deepEqual([lookup.code, lookup.result], ["unavailable", undefined]);
  const sweep = { effort: "Atlas", action: "sweep" };
  assert.equal((await a.ask("upkeep.apply", { ...sweep, expected: [] })).code, "host_failed");
  assert.equal((await a.ask("upkeep.preview", sweep)).code, "host_failed");
  assert.equal((await a.ask("burst.check", { effort: "Atlas" })).code, "host_failed");
  assert.deepEqual(reached, ["operationLookup", "upkeepApply", "upkeepPreview", "burstCheck"].map(method => `/bridge/${method}`));
});

test("a worker's commands and models are its own host's, and no model list is an answer", { timeout: 5000 }, async t => {
  const studio = await owner("studio");
  t.after(studio.close);
  let models = { harness: "claude", models: [], efforts: [], current: {} };
  studio.handlers.commands = async (...args) => (studio.calls.push(["commands", ...args]), [{ name: "clear" }]);
  studio.handlers.models = async (...args) => (studio.calls.push(["models", ...args]), models);
  const a = start("studio", studio);
  t.after(a.end);
  await a.greeted();
  const params = { block: "block:a", harness: "claude" };
  assert.deepEqual((await a.ask("harness.commands", params)).result, [{ name: "clear" }]);
  assert.deepEqual((await a.ask("harness.models", params)).result, models);
  models = null;
  assert.deepEqual(await a.ask("harness.models", params).then(f => [f.code, f.result]), [undefined, null]);
  models = PENDING;
  assert.equal((await a.ask("harness.models", params)).code, "host_failed");
  assert.deepEqual(studio.calls.find(([m]) => m === "models"), ["models", "block:a", "claude"]);
});

test("an effort's setting is saved on its own host and answered with the rows it changed", { timeout: 5000 }, async t => {
  const [studio, attic] = [await owner("studio"), await owner("attic")];
  t.after(() => (studio.close(), attic.close()));
  const methods = ["settings", "configSet", "configUnset"];
  const saved = [{ key: "interval", value: 9 }, { key: "burst.max", value: 4 }, { key: "burst.max.codex", value: 2 }, { key: "burst.maximum", value: 1 }];
  let rows = saved, write = [];
  const asked = engine(studio, methods, op => op === "settings" ? rows : write);
  const elsewhere = engine(attic, methods, () => assert.fail("the other host was asked"));
  const [a, b] = [start("studio", studio), start("attic", attic)];
  t.after(() => (a.end(), b.end()));
  await Promise.all([a.greeted(), b.greeted()]);
  const scope = { kind: "effort", effort: "Atlas" };
  const set = () => a.ask("settings.set", { scope, key: "burst.max", value: "4" });
  assert.deepEqual((await set()).result, saved.slice(1, 3));
  assert.deepEqual((await a.ask("settings.unset", { scope, key: "interval" })).result, saved.slice(0, 1));
  assert.deepEqual(asked, [
    ["settings.set", { scope, key: "burst.max", value: "4" }], ["settings", { effort: "Atlas" }],
    ["settings.unset", { scope, key: "interval" }], ["settings", { effort: "Atlas" }],
  ]);
  // A refusal has the owner's reason. Without an answer, or the saved rows, it may have been saved.
  write = engineError("operation_failed", "This setting is outside the selected scope.");
  assert.deepEqual(await set().then(f => [f.code, f.error]), ["host_failed", "This setting is outside the selected scope."]);
  // The engine took the change, and its reply never came.
  for (const code of ["disconnected_after_dispatch", "timeout_after_dispatch"]) {
    write = engineError(code, "rex-effort serve: connection closed");
    assert.equal((await set()).code, "unconfirmed", code);
  }
  write = [];
  rows = engineError("operation_failed", "no");
  assert.equal((await set()).code, "unconfirmed");
  studio.handlers.configSet = async () => PENDING;
  assert.equal((await set()).code, "unconfirmed");
  // The host's global settings are its own.
  assert.equal((await a.ask("settings.set", { scope: { kind: "global" }, key: "burst.max", value: "4" })).code, "invalid_request");
  for (const op of ["settings.patch", "settings.global"]) assert.equal((await a.ask(op, { scope })).code, "unsupported_operation", op);
  assert.equal(asked.filter(([op]) => op === "settings.set").length, 5);
  assert.deepEqual(elsewhere, []);
});

test("a host's changed settings are announced, for that host only", { timeout: 5000 }, async t => {
  const [studio, attic] = [await owner("studio"), await owner("attic")];
  t.after(() => (studio.close(), attic.close()));
  const [a, b] = [start("studio", studio), start("attic", attic)];
  t.after(() => (a.end(), b.end()));
  await Promise.all([a.greeted(), b.greeted()]);
  const changed = f => f.event?.event === "effort.config_changed";
  studio.push({ host: "local", config: true });
  // The Board's patch comes after it on the same stream, so what the event caused has been written.
  studio.push({ patch: { effort: "Atlas" } });
  await a.until(f => f.patch);
  assert.deepEqual(a.frames.filter(changed), [{ version: 1, event: { event: "effort.config_changed" } }]);
  await b.ask("board", { effort: "Atlas" });
  assert.equal(b.frames.some(changed), false);
});

test("an approval is answered on its own host once, and only the bridge's positive answer counts", { timeout: 5000 }, async t => {
  const [studio, attic] = [await owner("studio"), await owner("attic")];
  t.after(() => (studio.close(), attic.close()));
  const asked = { approvals: [{ id: 5, kind: "command", command: "ls", cwd: null, reason: null, files: [], at: null }], text: "Work" };
  let outcome;
  studio.handlers.live = async (...args) => (studio.calls.push(["live", ...args]), asked);
  studio.handlers.approve = async (...args) => {
    studio.calls.push(["approve", ...args]);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  const a = start("studio", studio);
  const b = start("attic", attic);
  t.after(() => (a.end(), b.end()));
  await Promise.all([a.greeted(), b.greeted()]);
  const offered = async relay => (await relay.ask("ping")).result.protocol.operations.filter(op => op.startsWith("terminal."));
  assert.deepEqual(await offered(a), ["terminal.live", "terminal.approve"]);
  assert.deepEqual(await offered(b), []);

  assert.deepEqual((await a.ask("terminal.live", { block: "block:a" })).result, asked);
  const approve = () => a.ask("terminal.approve",
    { effort: "Atlas", block: "block:a", requestId: randomUUID(), approvalId: 5, decision: "acceptForSession" });
  assert.deepEqual((await approve()).result, { status: "done", value: { applied: true } });
  const answers = () => studio.calls.filter(([m]) => m === "approve");
  assert.deepEqual(answers(), [["approve", "Atlas", "block:a", 5, "acceptForSession"]]);
  // A bridge that is not loaded yet, or answers anything else, has confirmed nothing.
  for (const answer of [{ applied: true }, PENDING, Error("approve: not an open question of this block")]) {
    outcome = answer;
    const reply = await approve();
    assert.deepEqual([reply.code, reply.result], ["host_failed", undefined]);
    if (answer instanceof Error) assert.equal(reply.error, answer.message);
  }
  assert.equal(answers().length, 4);
});

test("an effort's settings are read from its own host only, as asked, and a read writes nothing", { timeout: 5000 }, async t => {
  const [studio, attic] = [await owner("studio"), await owner("attic")];
  t.after(() => (studio.close(), attic.close()));
  const writes = [];
  for (const [host, interval] of [[studio, 9], [attic, 5]]) {
    host.handlers.settings = async (...args) => (host.calls.push(["settings", ...args]),
      { rows: [{ key: "interval", value: interval, source: "effort", area: "Effort", by: host === studio ? "studio" : "attic" }] });
    for (const method of ["configSet", "configUnset", "configPatch"]) host.handlers[method] = async (...args) => writes.push([method, ...args]);
  }
  const a = start("studio", studio);
  const b = start("attic", attic);
  t.after(() => (a.end(), b.end()));
  await Promise.all([a.greeted(), b.greeted()]);

  assert.ok((await a.ask("ping")).result.protocol.operations.includes("settings"));
  // The same effort name on two hosts: each answer is its own host's, and each host is asked once, for that effort.
  assert.deepEqual((await a.ask("settings", { effort: "Atlas" })).result.rows[0], { key: "interval", value: 9, source: "effort", area: "Effort", by: "studio" });
  assert.equal((await b.ask("settings", { effort: "Atlas" })).result.rows[0].value, 5);
  assert.deepEqual(studio.calls.filter(([m]) => m === "settings"), [["settings", "Atlas"]]);
  assert.deepEqual(attic.calls.filter(([m]) => m === "settings"), [["settings", "Atlas"]]);
  assert.deepEqual(writes, []);
});

test("a host whose bridge has no settings read is not offered it and is asked nothing", { timeout: 5000 }, async t => {
  const studio = await owner("studio");
  t.after(studio.close);
  const a = start("studio", studio);
  t.after(a.end);
  await a.greeted();
  assert.equal((await a.ask("ping")).result.protocol.operations.includes("settings"), false);
  assert.equal(studio.calls.some(([m]) => m === "settings"), false);
});

test("a dropped host ends the relay; the next one reads afresh and repeats nothing", { timeout: 5000 }, async t => {
  const studio = await owner("studio");
  t.after(studio.close);
  const first = start("studio", studio);
  await first.greeted();
  let release;
  studio.state.slice = new Promise(done => (release = done));
  void first.ask("transcript.slice", { effort: "Atlas", block: "block:a" });
  studio.drop();
  await first.gone;
  release();
  studio.state.slice = null;

  const second = start("studio", studio);
  t.after(second.end);
  await second.greeted();
  assert.equal((await second.ask("board", { effort: "Atlas" })).result.name, "Atlas");
  assert.equal(studio.calls.filter(([method]) => method === "transcriptSlice").length, 1);
});

test("a wrong password never greets and sends nothing", { timeout: 5000 }, async t => {
  const studio = await owner("studio");
  t.after(studio.close);
  const a = start("studio", studio, "wrong");
  t.after(a.end);
  const { connectionStatus } = await a.until(f => f.connectionStatus?.state === "locked");
  assert.deepEqual(connectionStatus, { state: "locked", url: studio.url, version: "0.1.4", efforts: null });
  assert.ok(a.frames.every(f => f.connectionStatus));
  assert.deepEqual(studio.calls, []);
});

test("Check again returns only the named relay's safe observation", { timeout: 5000 }, async t => {
  const [studio, attic] = [await owner("studio"), await owner("attic")];
  t.after(() => (studio.close(), attic.close()));
  const a = start("studio", studio);
  const b = start("attic", attic, "wrong");
  t.after(() => (a.end(), b.end()));
  await a.greeted();
  await b.until(f => f.connectionStatus?.state === "locked");
  const before = a.frames.length;
  a.check();
  assert.deepEqual(
    (await a.until(f => a.frames.indexOf(f) >= before && f.connectionStatus)).connectionStatus,
    { state: "up", url: studio.url, version: "0.1.4", efforts: 1 },
  );
  assert.equal(b.frames.filter(f => f.connectionStatus?.state === "locked").length, 1);
  assert.equal(studio.calls.filter(([method]) => method === "portfolio").length, 1);
  assert.ok(!JSON.stringify([a.frames, b.frames, a.logs, b.logs]).includes(studio.password));
});

// The files a packaged run uses: the preview's copy of the relay, and an Effort app's Resources holding the
// built gateway and SDK. EFFORT_RELAY_TEST_APP=/Applications/Effort.app runs an installed app's own runtime
// and gateway instead, still on the disposable home and owner below.
function distribution(root, useInstalled = true) {
  const script = join(root, "Rune.app/Contents/Resources/host-relay.mjs");
  mkdirSync(dirname(script), { recursive: true });
  cpSync(fileURLToPath(new URL("./host-relay.mjs", import.meta.url)), script);
  cpSync(fileURLToPath(new URL("./peer-project.mjs", import.meta.url)), join(dirname(script), "peer-project.mjs"));
  const app = process.env.EFFORT_RELAY_TEST_APP;
  if (app && useInstalled) return { script, node: join(app, "Contents/MacOS/Effort"), gateway: join(app, "Contents/Resources/node_modules/@effort/gateway") };
  execFileSync(process.execPath, [fileURLToPath(new URL("../../packages/gateway/scripts/build.mjs", import.meta.url))]);
  const modules = join(root, "Effort.app/Contents/Resources/node_modules/@effort");
  for (const name of ["gateway", "client-ts"])
    for (const part of ["package.json", "dist"])
      cpSync(fileURLToPath(new URL(`../../packages/${name}/${part}`, import.meta.url)), join(modules, name, part), { recursive: true });
  return { script, node: process.execPath, gateway: join(modules, "gateway") };
}

test("the packaged relay reads the connection and password from the effort home", { timeout: 20_000 }, async t => {
  const studio = await owner("studio");
  const studioSettings = { rows: [{ key: "interval", value: 9, source: "effort", area: "Effort" }] };
  studio.handlers.settings = async (...args) => {
    studio.calls.push(["settings", ...args]);
    return studioSettings;
  };
  const root = mkdtempSync(join(tmpdir(), "rune relay "));
  t.after(() => (studio.close(), rmSync(root, { recursive: true, force: true })));
  const { script, node, gateway } = distribution(root);
  const home = join(root, "home");
  mkdirSync(home);
  writeFileSync(join(home, "burst.json"), JSON.stringify({ hosts: { studio: studio.url } }));
  writeFileSync(join(home, "host-passwords.json"), JSON.stringify({ studio: studio.password }), { mode: 0o600 });

  const child = spawn(node, [script, gateway, "studio", "0.1.4"], {
    env: { ELECTRON_RUN_AS_NODE: "1", REX_EFFORT_HOME: home, HOME: root },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  let errors = "";
  child.stderr.on("data", chunk => (errors += chunk));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value ?? assert.fail(errors));

  assert.deepEqual((await next()).connectionStatus, { state: "connecting", url: studio.url, version: null, efforts: null });
  let frame = await next();
  while (frame.connectionStatus && frame.connectionStatus.state !== "up") frame = await next();
  assert.deepEqual(frame.connectionStatus, { state: "up", url: studio.url, version: "0.1.4", efforts: 1 });
  assert.equal((await next()).link, "up");
  child.stdin.write(JSON.stringify({ version: 1, id: 2, op: "board", params: { effort: "Atlas" } }) + "\n");
  assert.equal((await next()).result.by, "studio");
  child.stdin.write(JSON.stringify({ version: 1, id: 3, op: "block.send", params: { effort: "Atlas", block: "block:a", text: "go" } }) + "\n");
  assert.deepEqual((await next()).result, { status: "delivered" });
  assert.deepEqual(sends(studio), [["send", "Atlas", "block:a", "go"]]);
  child.stdin.write(JSON.stringify({ version: 1, id: 4, op: "archived", params: { effort: "Atlas" } }) + "\n");
  assert.equal((await next()).result[0].name, "studio Atlas");
  assert.deepEqual(studio.calls.filter(([method]) => method === "archived"), [["archived", "Atlas"]]);
  child.stdin.write(JSON.stringify({ version: 1, id: 5, op: "settings", params: { effort: "Atlas" } }) + "\n");
  assert.deepEqual((await next()).result, studioSettings);
  assert.deepEqual(studio.calls.filter(([method]) => method === "settings"), [["settings", "Atlas"]]);
  child.stdin.write(JSON.stringify({ id: 6, op: "ping" }) + "\n");
  assert.equal((await next()).result.archiveTranscriptScope, true);
  const query = { limit: 100 };
  child.stdin.write(JSON.stringify({ version: 1, id: 7, op: "transcript.slice", archiveTranscript: true,
    params: { effort: "Atlas", block: "block:a", query } }) + "\n");
  assert.equal((await next()).result.messages[0].text, "studio mail@studio");
  assert.deepEqual(studio.calls.filter(([method]) => method === "transcriptSlice"),
    [["transcriptSlice", { effort: "Atlas", block: "block:a" }, query]]);


  const exited = new Promise(done => child.once("exit", done));
  child.stdin.end();
  assert.equal(await exited, 0);
  assert.equal(errors.includes(studio.password), false);
});


test("the packaged committed launch uses only its exact selector and refuses old gateways", { timeout: 20_000 }, async t => {
  const studio = await owner("studio");
  const root = mkdtempSync(join(tmpdir(), "rune committed relay "));
  t.after(() => (studio.close(), rmSync(root, { recursive: true, force: true })));
  const { script, node, gateway } = distribution(root, false);
  const home = join(root, "home");
  mkdirSync(home);
  writeFileSync(join(home, "burst.json"), JSON.stringify({ hosts: { studio: studio.url } }));
  writeFileSync(join(home, "host-passwords.json"), JSON.stringify({ studio: studio.password }), { mode: 0o600 });
  const ownerId = randomUUID();
  writeFileSync(join(home, "host-connections.v1.json"), JSON.stringify({
    version: 1, ownerId, rows: [{ name: "studio", revision: 2, url: studio.url, password: studio.password }], receipts: [],
  }), { mode: 0o600 });

  async function useRelay(args, run) {
    const child = spawn(node, [script, gateway, "studio", "0.1.4", ...args], {
      env: { REX_EFFORT_HOME: home, HOME: root }, stdio: ["pipe", "pipe", "pipe"],
    });
    const exited = once(child, "close");
    t.after(() => child.kill());
    const frames = [];
    let errors = "";
    child.stderr.on("data", chunk => { errors += chunk; });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const next = async () => {
      const line = await lines.next();
      if (line.done) throw Error("The fixture relay closed");
      const frame = JSON.parse(line.value);
      frames.push(frame);
      return frame;
    };
    try {
      await run(child, next);
    } finally {
      child.kill();
      await exited;
      assert.equal(JSON.stringify([frames, errors]).includes(studio.password), false);
    }
  }

  await useRelay(["--committed", ownerId, "2"], async (child, next) => {
    for (let frame = await next(); frame.link !== "up"; frame = await next()) {}
    child.stdin.write(JSON.stringify({ version: 1, id: 7, op: "board", params: { effort: "Atlas" } }) + "\n");
    for (;;) {
      const frame = await next();
      if (frame.id !== 7) continue;
      assert.equal(frame.result.by, "studio");
      break;
    }
  });
  const after = studio.calls.filter(([method]) => method === "board").length;
  for (const selector of [["--committed", ownerId, "1"], ["--committed", randomUUID(), "2"], []])
    await useRelay(selector, async (_child, next) => assert.equal((await next()).connectionStatus.state, "invalid"));

  // These exports are what a gateway from before the private committed reader offers.
  writeFileSync(join(gateway, "dist/node.js"), 'export { HostConnection, hostPasswords } from "./peers.js";\n'
    + 'export { readRoutingSettings } from "./routingSettings.js";\n');
  for (const selector of [["--committed", ownerId, "2"], []])
    await useRelay(selector, async (_child, next) => assert.equal((await next()).connectionStatus.state, "invalid"));
  assert.equal(studio.calls.filter(([method]) => method === "board").length, after);
});

test("archive history uses the scoped overload, without changing the live watch", { timeout: 5000 }, async t => {
  const studio = await owner("studio");
  t.after(studio.close);
  const client = start("studio", studio);
  t.after(client.end);
  await client.greeted();
  const ping = await client.ask("ping", {});
  assert.equal(ping.result.archiveTranscriptScope, true);
  const query = { limit: 100 };
  await client.ask("transcript.slice", { effort: "Live", block: "block:a", query });
  await client.ask("transcript.slice", { effort: "Archived", block: "block:a", query }, { archiveTranscript: true });
  assert.deepEqual(studio.calls.filter(([method]) => method === "transcriptSlice"), [
    ["transcriptSlice", "block:a", query],
    ["transcriptSlice", { effort: "Archived", block: "block:a" }, query],
  ]);
  studio.push({ block: "block:a" });
  assert.deepEqual((await client.until(f => f.event)).event, { event: "transcript.changed", effort: "Live", block: "block:a" });
  assert.ok(studio.calls.every(([method]) => ["portfolio", "transcriptSlice"].includes(method)));
});

test("live File lookup and preview use only the explicit desktop owner methods", { timeout: 5000 }, async t => {
  const [studio, attic, older] = await Promise.all(["studio", "attic", "older"].map(owner));
  t.after(() => [studio, attic, older].forEach(host => host.close()));
  for (const host of [studio, attic, older]) {
    const label = host.password.slice("secret-".length);
    const canonical = `/synthetic/${label}/example.md`;
    host.handlers.findFiles = (effort, block, paths) => {
      host.calls.push(["findFiles", effort, block, paths]);
      return paths.map(path => path === "./example.md" ? canonical : null);
    };
    if (host === older) continue;
    host.handlers.readFile = (effort, block, path) => {
      host.calls.push(["readFile", effort, block, path]);
      if (path !== canonical) throw Error("Private fixture path must not escape");
      return { kind: "text", path, text: `# ${label} sample`, truncated: false };
    };
  }
  const [a, b, c] = [start("studio", studio), start("attic", attic), start("older", older)];
  t.after(() => [a, b, c].forEach(client => client.end()));
  await Promise.all([a.greeted(), b.greeted(), c.greeted()]);
  const scope = { effort: "Atlas", block: "block:namesake" };
  const candidates = { ...scope, paths: ["./example.md", "./missing.md"] };
  const advertised = (await a.ask("ping")).result.protocol.operations;
  assert.ok(advertised.includes("file.find") && advertised.includes("file.read"));
  assert.deepEqual((await a.ask("file.find", candidates)).result, ["/synthetic/studio/example.md", null]);
  assert.equal((await a.ask("file.read", { ...scope, path: "/synthetic/studio/example.md" })).result.text, "# studio sample");
  assert.deepEqual(attic.calls.filter(([method]) => method === "findFiles" || method === "readFile"), []);
  assert.deepEqual((await b.ask("file.find", candidates)).result, ["/synthetic/attic/example.md", null]);
  assert.equal((await b.ask("file.read", { ...scope, path: "/synthetic/attic/example.md" })).result.text, "# attic sample");
  const refused = await a.ask("file.read", { ...scope, path: "/synthetic/attic/example.md" });
  assert.equal(refused.code, "unavailable");
  assert.equal(refused.error, "The file is unavailable.");
  assert.equal((await a.ask("file.find", { ...candidates, effort: "Atlas@attic" })).code, "invalid_request");
  assert.equal((await a.ask("file.read", { ...scope, block: "block:namesake@attic", path: "./example.md" })).code, "invalid_request");
  assert.equal((await c.ask("file.find", candidates)).code, "unsupported_operation");
  assert.equal((await c.ask("file.read", { ...scope, path: "./example.md" })).code, "unsupported_operation");
  assert.deepEqual(older.calls.filter(([method]) => method === "findFiles" || method === "readFile"), []);
  assert.deepEqual(studio.calls.filter(([method]) => method === "findFiles" || method === "readFile"), [
    ["findFiles", "Atlas", "block:namesake", candidates.paths],
    ["readFile", "Atlas", "block:namesake", "/synthetic/studio/example.md"],
    ["readFile", "Atlas", "block:namesake", "/synthetic/attic/example.md"],
  ]);
});

test("the archived report is read only through the explicitly capable owner of the exact row and path", { timeout: 5000 }, async t => {
  const [studio, attic] = [await owner("studio"), await owner("attic")];
  t.after(() => (studio.close(), attic.close()));
  const path = "/fixture/reports/report #%.md";
  const calls = [];
  const request = { effort: "Atlas", block: "block:a", path };
  studio.handlers.archived = async effort => effort === "Atlas" ? [{ id: "block:a", report: path }] : [];
  studio.handlers.readFile = async (...args) => {
    calls.push(args);
    return { path, kind: "text", text: "# Studio synthetic", truncated: false };
  };
  const a = start("studio", studio);
  const b = start("attic", attic);
  t.after(() => (a.end(), b.end()));
  await Promise.all([a.greeted(), b.greeted()]);
  assert.ok((await a.ask("ping")).result.protocol.operations.includes("archived.report"));
  assert.equal((await b.ask("ping")).result.protocol.operations.includes("archived.report"), false);
  assert.equal((await b.ask("archived.report", request)).code, "unsupported_operation");
  for (const params of [{ ...request, effort: "Other" }, { ...request, block: "block:b" }, { ...request, path: "/fixture/other.md" }]) {
    assert.equal((await a.ask("archived.report", params)).code, "unavailable");
  }
  assert.equal(calls.length, 0);
  assert.equal((await a.ask("archived.report", request)).result.text, "# Studio synthetic");
  assert.deepEqual(calls, [["Atlas", "block:a", path]]);
  studio.handlers.archived = async () => [{ id: "block:a", report: path }, { id: "block:a", report: path }];
  assert.equal((await a.ask("archived.report", request)).code, "unavailable");
  assert.equal(calls.length, 1);
  assert.ok(!attic.calls.some(([method]) => ["archived", "readFile"].includes(method)));
});

test("a Board's patches and an effort's summary cross whole, as their owner wrote them", { timeout: 5000 }, async t => {
  const studio = await owner("studio");
  t.after(() => studio.close());
  const a = start("studio", studio);
  t.after(() => a.end());
  await a.greeted();
  const revision = sequence => ({ host: "local", epoch: "one", sequence, observedAt: "2026-12-13T10:00:00Z" });
  const project = JSON.stringify(["local", "/Users/x/a"]);
  const home = {
    name: "Atlas", host: "local", projectKey: project, revision: revision(1),
    blocks: [{ id: "block:a", text: "mail me@studio", settings: { model: "m", effort: "high" } }],
    actions: [{ effort: "Atlas", block: "block:a" }],
  };
  const patches = [
    { effort: "Atlas", home, revision: revision(1) },
    { effort: "Atlas", block: "block:a", fields: { predecessor: "block:b" }, revision: revision(2) },
    { effort: "Atlas", prs: [{ n: 1, blocks: ["block:a"] }], revision: revision(3) },
    { effort: "Atlas", fields: { at: "2026-12-13T10:00:01Z", owners: { "block:a": 1 } }, revision: revision(4) },
    { summary: { name: "Borealis", effort: true, live: true, session: "Borealis", projectKey: project,
      inbox: [{ id: "q", kind: "ask", block: "block:a" }] }, boardRevision: revision(5) },
  ];
  for (const patch of patches) studio.push({ patch });
  await a.until(f => f.patch?.summary);
  assert.deepEqual(a.frames.filter(f => f.patch).map(f => f.patch), patches);
  // A summary is its own row: the list is not read again for it.
  assert.equal(a.frames.some(f => f.event), false);
});

test("a list that changed on the host is announced once, after this side has read it", { timeout: 5000 }, async t => {
  // Reads over loopback can finish within one millisecond of each other; here they always do.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-13T10:00:00Z") });
  const studio = await owner("studio");
  t.after(() => studio.close());
  const a = start("studio", studio);
  t.after(() => a.end());
  await a.greeted();
  const reads = () => studio.calls.filter(([method]) => method === "portfolio").length;
  const announced = () => a.frames.filter(f => f.event?.event === "portfolio.changed").length;
  // {}: a plain session came or went; the other is what the gateway's own service says.
  for (const [i, change] of [{}, { host: "local", setup: true, portfolio: true }].entries()) {
    const before = reads();
    studio.push(change);
    while (announced() <= i) await a.until(f => f.event && announced() > i);
    // Whatever the first notice still causes comes before the answer to a later request.
    await a.ask("board", { effort: "Atlas" });
    assert.equal(reads(), before + 1);
    assert.equal(announced(), i + 1);
  }
});
