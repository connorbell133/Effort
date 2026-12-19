import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate as tick, setTimeout as delay } from "node:timers/promises";
import {
  createClient, configuration, canUseLegacyPath, canUseNodeHelper, EngineError, ENGINE_PROTOCOL_VERSION, operations, legacyOperations,
  rejections, engineOperationNeedsRex,
} from "@effort/client-ts";

const json = name => JSON.parse(readFileSync(new URL("../../../engine/protocol/" + name, import.meta.url), "utf8"));
const wire = json("wire-v1.fixtures.json");
const manifest = json("operations-v1.json");
const current = wire.discovery[1].result;
const legacy = wire.discovery[2].result;
const params = { effort: "Fixture" };
const lookup = { ...params, requestId: "launch-1" };
const traceparent = "00-11111111111111111111111111111111-2222222222222222-01";

function fixture(t, options = {}) {
  const peers = [], sent = [], events = [], patches = [];
  const client = createClient({
    retryMs: 1,
    timeoutMs: 1000,
    connect(receiver) {
      peers.push(receiver);
      return { write(line) {
        assert.ok(line.endsWith("\n"));
        sent.push(JSON.parse(line));
      }, close() {} };
    },
    onEvent: event => events.push(event),
    onPatch: patch => patches.push(patch),
    ...options,
  });
  client.start();
  t.after(() => client.stop());
  const receive = message => peers.at(-1).line(JSON.stringify(message));
  const link = (link, engine = "typescript") => receive({ link, engine, version: 1 });
  const ping = async (result = current) => {
    assert.equal(sent.at(-1)?.op, "ping");
    receive({ id: sent.at(-1).id, result });
    await tick();
  };
  link("up");
  return { client, peers, sent, events, patches, receive, link, ping };
}

const failure = (code, afterDispatch, fallback = false) => error => {
  assert.ok(error instanceof EngineError);
  assert.equal(error.code, code);
  assert.equal(error.afterDispatch, afterDispatch);
  assert.equal(canUseLegacyPath(error), fallback);
  return true;
};

test("inventory, capability flags and examples agree with the portable contracts", async t => {
  const defs = json("wire-v1.schema.json").$defs;
  assert.deepEqual(operations, defs.request.properties.op.enum);
  assert.deepEqual(rejections, defs.rejection.properties.code.enum);
  assert.deepEqual(legacyOperations, wire.legacyOperations);
  for (const [op, contract] of Object.entries(manifest)) {
    assert.equal(ENGINE_PROTOCOL_VERSION, contract.version);
    assert.equal(contract.advertise, op);
    assert.equal(contract.needsRex, engineOperationNeedsRex(op));
    assert.equal(contract.legacy, legacyOperations.includes(op));
    const { accepted, rejected } = json(contract.fixtures);
    for (const { request, reply } of accepted) {
      const { client, sent, ping, receive } = fixture(t, { audience: request.audience });
      const pending = client.requestEngine(op, request.params);
      assert.deepEqual(sent, [wire.discovery[0]]);
      // The discovery example is deliberately a subset. Exercise every manifest
      // example against a peer that advertises the full v1 operation inventory.
      const protocol = { ...current.protocol, operations };
      if (request.audience) protocol.audiences = [request.audience];
      await ping({ ...current, protocol });
      const id = sent[1].id;
      assert.deepEqual(sent[1], { ...request, id });
      receive({ ...reply, id });
      assert.deepEqual(await pending, reply.result);
    }
    // Versioned-only operations rely on the host validator for full parameter checks.
    if (!legacyOperations.includes(op) && op !== "operation.lookup") continue;
    for (const { request, code } of rejected) {
      // The SDK creates the envelope itself. Feed it only parameter failures.
      if (request.version !== 1 || request.op !== op || "extra" in request) continue;
      const { client, sent } = fixture(t);
      await assert.rejects(client.requestEngine(op, request.params), failure(code, false));
      assert.equal(sent.length, 0);
    }
  }
});

test("guarded Finished retirement never dispatches or permits fallback on an older owner", async t => {
  const guarded = { effort: "Fixture", action: "retire", block: "block:target", exactBlock: true, finishedOnly: true };
  for (const op of ["upkeep.preview", "upkeep.apply"]) {
    const { client, sent, ping } = fixture(t);
    const request = op === "upkeep.apply" ? { ...guarded, expected: [{ id: "a".repeat(64), fingerprint: "b".repeat(64) }] } : guarded;
    const attempt = client.requestEngine(op, request);
    const refusal = assert.rejects(attempt, failure("unsupported_operation", false));
    const { upkeepFinishedOnly: _, ...previous } = current.protocol;
    await ping({ ...current, protocol: { ...previous, operations } });
    await refusal;
    assert.deepEqual(sent, [wire.discovery[0]]);
  }
});

test("a busy owner's refusal says the command never started, and an execution failure says it may have", async t => {
  const { client, sent, ping, receive } = fixture(t);
  const busy = client.requestEngine("board", params);
  await ping({ ...current, protocol: { ...current.protocol, operations } });
  receive({ version: 1, id: sent[1].id, code: "busy", error: "The engine is busy running commands." });
  await assert.rejects(busy, failure("busy", false));
  const failed = client.requestEngine("board", params);
  await tick();
  receive({ version: 1, id: sent[2].id, code: "operation_failed", error: "Rex refused." });
  await assert.rejects(failed, failure("operation_failed", true));
});

test("an older capability list leaves the catalog request off the wire", async t => {
  const { client, sent, ping, receive } = fixture(t);
  const params = { kind: "claude" };
  const catalog = assert.rejects(client.requestEngine("harness.catalog", params), failure("unsupported_operation", false, true));
  await ping({ ...current, protocol: { ...current.protocol, operations: ["harness.profileModels"] } });
  await catalog;
  assert.deepEqual(sent.map(request => request.op), ["ping"]);
  const models = client.requestEngine("harness.profileModels", params);
  await tick();
  assert.deepEqual(sent.map(request => request.op), ["ping", "harness.profileModels"]);
  receive({ version: 1, id: sent[1].id, result: [{ id: "opus", label: "Opus", description: "" }] });
  assert.deepEqual(await models, [{ id: "opus", label: "Opus", description: "" }]);
});

test("only a Node owner that refused before dispatch can select the Node helper", async t => {
  const refusal = async implementation => {
    const { client, ping } = fixture(t);
    const reply = { ...current, protocol: { ...current.protocol, operations: ["board"] } };
    if (implementation === undefined) delete reply.implementation;
    else reply.implementation = implementation;
    const pending = client.requestEngine("burst.check", params).catch(error => error);
    await ping(reply);
    return pending;
  };
  const older = await refusal(undefined);
  assert.equal(older.code, "unsupported_operation");
  assert.equal(older.ownerImplementation, null);
  assert.equal(canUseNodeHelper(older), true);
  const node = await refusal("effort-node");
  assert.equal(node.ownerImplementation, "effort-node");
  assert.equal(canUseNodeHelper(node), true);
  const peer = await refusal("effort-python-peer");
  assert.equal(peer.ownerImplementation, "effort-python-peer");
  assert.equal(peer.operation, "burst.check");
  assert.equal(canUseLegacyPath(peer), true);
  assert.equal(canUseNodeHelper(peer), false);

  const { client, link } = fixture(t);
  link("down");
  const down = await client.requestEngine("burst.check", params).catch(error => error);
  assert.equal(down.code, "unavailable_before_dispatch");
  assert.equal(canUseNodeHelper(down), false);
  assert.equal(canUseNodeHelper(new EngineError("unsupported_version", "Unsupported engine capabilities")), false);
  assert.equal(canUseNodeHelper(new EngineError("unsupported_operation", "late", { afterDispatch: true, ownerImplementation: null })), false);
});

test("an older owner cannot authorize a native terminal attachment", async t => {
  const { client, sent, ping } = fixture(t);
  const pending = assert.rejects(
    client.requestEngine("terminal.attach", { host: "local", effort: "Fixture", block: "block:worker" }),
    failure("unsupported_operation", false, true),
  );
  await ping({ ...current, protocol: { ...current.protocol, operations: ["board", "terminal.capture"] } });
  await pending;
  assert.deepEqual(sent.map(request => request.op), ["ping"]);
});

test("one discovery, reordered answers, invalid IDs, interleaved pushes and snapshots", async t => {
  const { client, sent, ping, events, patches, receive } = fixture(t);
  const payload = { ...params };
  const first = client.requestEngine("board", payload, undefined, { traceparent });
  payload.effort = "changed";
  const second = client.requestEngine("board", params);
  assert.equal(sent.length, 1);
  await ping();
  assert.deepEqual(sent[1], { ...wire.acceptedRequests[0], traceparent });
  for (const id of [0, -1, "2", 2.25, null, Number.MAX_SAFE_INTEGER + 1, 99]) receive({ id, version: 1, result: "bad" });
  const [firstResult, secondResult] = json(manifest.board.fixtures).accepted.map(example => example.reply.result);
  receive(wire.pushes[1]);
  receive({ version: 1, id: 3, result: secondResult });
  receive(wire.pushes[2]);
  receive({ version: 1, id: 2, result: firstResult });
  assert.deepEqual(await Promise.all([first, second]), [firstResult, secondResult]);
  assert.deepEqual(events, [wire.pushes[1].event]);
  assert.deepEqual(patches, [wire.pushes[2].patch]);
});

test("the app audience reaches only owners that advertise it", async t => {
  const { client, sent, ping, receive } = fixture(t, { audience: "app" });
  const result = json(manifest.board.fixtures).accepted[0].reply.result;
  const older = client.requestEngine("board", params);
  await ping({ ...current, protocol: { ...current.protocol, audiences: undefined } });
  assert.equal(Object.hasOwn(sent[1], "audience"), false);
  receive({ version: 1, id: sent[1].id, result });
  await older;

  const fresh = fixture(t, { audience: "app" });
  const asked = fresh.client.requestEngine("board", params);
  await fresh.ping({ ...current, protocol: { ...current.protocol, audiences: ["app"] } });
  assert.equal(fresh.sent[1].audience, "app");
  fresh.receive({ version: 1, id: fresh.sent[1].id, result });
  await asked;

  const cli = fixture(t);
  const plain = cli.client.requestEngine("board", params);
  await cli.ping({ ...current, protocol: { ...current.protocol, audiences: ["app"] } });
  assert.equal(Object.hasOwn(cli.sent[1], "audience"), false);
  cli.receive({ version: 1, id: cli.sent[1].id, result });
  await plain;
});

test("launch progress is scoped to its in-flight request and cannot complete a launch", async t => {
  const diagnostics = [];
  const { client, sent, ping, receive } = fixture(t, { onDiagnostic: value => diagnostics.push(value) });
  const { request, reply } = json("workflow-burst-cli-create-v1.fixtures.json").accepted[0];
  const updates = [];
  const launch = client.requestEngine(request.op, request.params, undefined, { onProgress: update => updates.push(update) });
  await ping({ ...current, protocol: { ...current.protocol, operations } });
  const id = sent.at(-1).id;
  const progress = { kind: "diagnostic", text: "warning from the worker" };
  receive({ version: 1, id: id + 1, progress });
  receive({ version: 2, id, progress });
  receive({ version: 1, id, progress: { kind: "invalid", text: "bad" } });
  receive({ version: 1, id, progress });
  assert.deepEqual(updates, [progress]);
  assert.deepEqual(diagnostics.map(({ frame }) => frame), ["progress", "progress"]);
  receive({ ...reply, id });
  assert.deepEqual(await launch, reply.result);
  receive({ version: 1, id, progress });
  assert.deepEqual(updates, [progress]);
});

test("cancelled discovery leaves the shared probe alive, legacy requests stay flat", async t => {
  const { client, sent, ping, receive } = fixture(t);
  const controller = new AbortController();
  const aborted = client.requestEngine("board", params, controller.signal);
  const other = client.requestEngine("board", params, undefined, { traceparent });
  controller.abort();
  await assert.rejects(aborted, failure("cancelled_before_dispatch", false));
  await ping(legacy);
  assert.deepEqual(sent.slice(1), [{ ...params, id: 2, op: "board" }]);
  const { revision, ...result } = json(manifest.board.fixtures).accepted[0].reply.result;
  receive({ id: 2, result });
  assert.deepEqual(await other, result);
  const missing = assert.rejects(client.requestEngine("operation.lookup", lookup), failure("unsupported_operation", false, true));
  await ping(legacy);
  await missing;
  assert.equal(sent.length, 3);
});

test("unsupported versions allow compatibility only before an operation write", async t => {
  const { client, sent, ping, receive } = fixture(t);
  const missing = assert.rejects(client.requestEngine("board", params), failure("unsupported_version", false, true));
  await ping({ runtime: "typescript", protocol: { version: 2, operations } });
  await missing;
  const rejected = assert.rejects(client.requestEngine("board", params), failure("unsupported_version", true));
  await ping();
  receive({ version: 1, id: sent.at(-1).id, code: "unsupported_version", error: "late" });
  await rejected;
});

test("Rex loss fails Board and leaves host receipt lookup available", async t => {
  const { client, sent, ping, receive, link } = fixture(t);
  const board = client.requestEngine("board", params);
  await ping();
  const receipt = client.requestEngine("operation.lookup", lookup);
  link("down");
  await assert.rejects(board, failure("disconnected_after_dispatch", true));
  assert.equal(client.ready("board"), false);
  assert.equal(client.ready("operation.lookup"), true);
  await ping();
  receive({ id: sent.at(-1).id, version: 1, result: null });
  assert.equal(await receipt, null);
  link("up", "other");
  await assert.rejects(client.requestEngine("board", params), failure("unavailable_before_dispatch", false, true));
});

test("terminal approvals reach the owner while the Rex event link is down", async t => {
  const { client, sent, ping, receive, link } = fixture(t);
  const { request, reply } = json(manifest["terminal.approve"].fixtures).accepted[0];
  link("down");
  assert.equal(client.ready("board"), false);
  assert.equal(client.ready("terminal.approve"), true);
  const pending = client.requestEngine("terminal.approve", request.params);
  await ping({ ...current, protocol: { ...current.protocol, operations: ["terminal.live", "terminal.approve"] } });
  const { id } = sent[1];
  assert.deepEqual(sent, [wire.discovery[0], { ...request, id }]);
  receive({ ...reply, id });
  assert.deepEqual(await pending, reply.result);
});

test("post-dispatch abort and disconnect never replay a launch across reconnect", async t => {
  const { client, sent, ping, peers, link, receive } = fixture(t);
  const controller = new AbortController();
  const launch = client.requestEngine("burst.create", { ...lookup, task: "start" }, controller.signal);
  await ping();
  controller.abort();
  peers[0].closed();
  await assert.rejects(launch, failure("disconnected_after_dispatch", true));
  await delay(10);
  assert.equal(peers.length, 2);
  peers[0].line(JSON.stringify(wire.pushes[0]));
  link("up");
  const result = client.requestEngine("operation.lookup", lookup);
  await ping();
  receive({ version: 1, id: sent.at(-1).id, result: null });
  await result;
  assert.deepEqual(sent.map(m => m.op), ["ping", "burst.create", "ping", "operation.lookup"]);
});

test("deadline and malformed answer both preserve dispatch uncertainty", async t => {
  const { client, sent, ping, receive } = fixture(t);
  const timed = assert.rejects(client.requestEngine("board", params, undefined, { timeoutMs: 10 }), failure("timeout_after_dispatch", true));
  await ping();
  await timed;
  const malformed = client.requestEngine("board", params);
  await tick();
  receive({ version: 2, id: sent.at(-1).id, result: "ignored" });
  await assert.rejects(malformed, failure("disconnected_after_dispatch", true));
});

test("configuration writes use host capabilities and preserve the note identity across a lost reply", async t => {
  const { client, sent, ping, link, peers, receive } = fixture(t);
  link("down");
  const edits = configuration(client);
  const note = { effort: "Fixture", text: "one\\ntwo", requestId: "note-1" };
  const first = edits.appendNote(note);
  await ping({ runtime: "typescript", protocol: { version: 1, operations: ["notes.append"] } });
  peers[0].closed();
  await assert.rejects(first, failure("disconnected_after_dispatch", true));
  await delay(10);
  link("down");
  assert.deepEqual(sent.map(m => m.op), ["ping", "notes.append"]);
  const recovery = edits.appendNote(note);
  await ping({ runtime: "typescript", protocol: { version: 1, operations: ["notes.append"] } });
  assert.deepEqual(sent.at(-1).params, sent[1].params);
  receive({ version: 1, id: sent.at(-1).id, result: [{ n: 1, at: null, text: note.text }] });
  assert.equal((await recovery).length, 1);
});
