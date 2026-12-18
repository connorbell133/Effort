import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { canUseLegacyPath, createBoardCache, createClient, EngineContractError, EngineRecoveryError } from "@effort/client-ts";
import { matchesResult } from "../dist/resultValidation.js";

const json = file => JSON.parse(readFileSync(new URL("../../../engine/protocol/" + file, import.meta.url), "utf8"));
const manifest = json("operations-v1.json");
const example = op => json(manifest[op].fixtures).accepted[0];
const discovery = json("wire-v1.fixtures.json").discovery;

function fixture(t, { legacy = false, boardBlockStatus = false } = {}) {
  const sent = [], events = [], diagnostics = [];
  let receiver;
  const scope = { host: "local", effort: "Fixture" };
  const cache = createBoardCache();
  const client = createClient({
    connect(peer) {
      receiver = peer;
      return { write: line => sent.push(JSON.parse(line)), close() {} };
    },
    onDiagnostic: diagnostic => diagnostics.push(diagnostic),
    onEvent: event => events.push(event),
    onPatch: patch => cache.patch(scope, patch),
  });
  client.start();
  t.after(() => client.stop());
  const send = frame => receiver.line(JSON.stringify(frame));
  send({ link: "up", engine: "typescript", ...(legacy ? {} : { version: 1 }) });
  async function discover(operations = Object.keys(manifest)) {
    assert.equal(sent.at(-1).op, "ping");
    send({ id: sent.at(-1).id, result: legacy ? discovery[2].result : {
      ...discovery[1].result,
      protocol: { version: 1, operations, ...(boardBlockStatus && { boardBlockStatus: true }) },
    } });
    await tick();
  }
  const answer = (result, versioned = !legacy) => send({ id: sent.at(-1).id, ...(versioned ? { version: 1 } : {}), result });
  return { client, send, answer, sent, events, diagnostics, discover, cache, scope };
}

test("the generated SDK result rules recognize the published corpus for each operation", () => {
  for (const [op, spec] of Object.entries(manifest)) {
    const fixtures = json(spec.fixtures);
    for (const { reply } of fixtures.accepted) assert.equal(matchesResult(op, reply.result), true, op);
    for (const result of fixtures.invalidResults) assert.equal(matchesResult(op, result), false, op);
  }
});

test("project folders requires its private owner's advertised read and validates the result", async t => {
  const op = "project.folders";
  const f = fixture(t);
  f.send({ engine: "typescript", link: "down" });
  const { request, reply } = json(manifest[op].fixtures).accepted[1];
  const pending = f.client.requestEngine(op, request.params);
  const refused = assert.rejects(pending, error => error instanceof EngineContractError && error.operation === op);
  await f.discover([op]);
  assert.deepEqual(f.sent.at(-1).params, request.params);
  f.answer({ ...reply.result, folders: [{ name: "bad", path: "relative", repo: false }] });
  await refused;

  const retry = f.client.requestEngine(op, request.params);
  await tick();
  f.answer(reply.result);
  assert.deepEqual(await retry, reply.result);

  for (const legacy of [false, true]) {
    const old = fixture(t, { legacy });
    const pending = old.client.requestEngine(op, { path: null });
    const refused = assert.rejects(pending, { code: "unsupported_operation" });
    await old.discover([]);
    await refused;
    assert.deepEqual(old.sent.map(frame => frame.op), ["ping"]);
  }
});

test("malformed versioned Board data rejects with a typed contract error", async t => {
  const f = fixture(t);
  const pending = f.client.requestEngine("board", { effort: "Fixture" });
  const check = assert.rejects(pending, error => {
    assert.ok(error instanceof EngineContractError);
    assert.equal(error.operation, "board");
    assert.equal(error.afterDispatch, true);
    assert.equal(canUseLegacyPath(error), false);
    return true;
  });
  await f.discover();
  f.answer({ ...example("board").reply.result, blocks: [{ id: "block:agent" }] });
  await check;
  assert.equal(f.client.ready("board"), true);
  const retry = f.client.requestEngine("board", { effort: "Fixture" });
  await tick();
  f.answer(example("board").reply.result);
  assert.deepEqual(await retry, example("board").reply.result);
});

test("Board details request block status only from an owner that advertises support", async t => {
  const { reply } = example("board.details");
  const details = reply.result;
  for (const boardBlockStatus of [false, true]) {
    const f = fixture(t, { boardBlockStatus });
    const pending = f.client.requestEngine("board.details", { effort: "Fixture" });
    await f.discover();
    assert.deepEqual(f.sent.at(-1).params, { effort: "Fixture", ...(boardBlockStatus && { includeBlockStatus: true }) });
    const blocks = details.blocks.map(block => boardBlockStatus ? { ...block, status: "working" } : block);
    f.answer({ ...details, blocks });
    assert.equal((await pending).blocks[0].status, boardBlockStatus ? "working" : undefined);
  }
});

test("a malformed launch confirmation keeps the durable ID and recovers only by lookup", async t => {
  const f = fixture(t);
  const { request } = example("burst.create");
  const pending = f.client.requestEngine(request.op, request.params);
  await f.discover();
  f.answer({ effort: request.params.effort, requestId: request.params.requestId, phase: "started" });
  let failure;
  await assert.rejects(pending, error => {
    failure = error;
    assert.ok(error instanceof EngineRecoveryError);
    assert.ok(error.cause instanceof EngineContractError);
    assert.equal(error.requestId, request.params.requestId);
    assert.equal(error.afterDispatch, true);
    assert.equal(canUseLegacyPath(error), false);
    return true;
  });
  const recovery = failure.recover();
  await tick();
  await f.discover();
  assert.deepEqual(f.sent.at(-1).params, { effort: request.params.effort, requestId: request.params.requestId });
  const receipt = { ...example("operation.lookup").reply.result, result: example("burst.create").reply.result };
  f.answer(receipt);
  assert.deepEqual(await recovery, { status: "recovered", result: receipt.result, receipt });
  assert.deepEqual(f.sent.map(message => message.op), ["ping", "burst.create", "ping", "operation.lookup"]);
});

test("malformed events and patches produce diagnostics without reaching the Board cache", t => {
  const f = fixture(t);
  const board = { ...json(manifest.board.fixtures).accepted[1].reply.result, revision: example("board").reply.result.revision };
  f.cache.snapshot(f.scope, board);
  const revision = { ...board.revision, sequence: board.revision.sequence + 1 };
  const valid = { effort: f.scope.effort, block: board.blocks[0].id, fields: { name: "Updated" }, revision };
  f.send({ version: 1, patch: { ...valid, fields: { name: 42 } } });
  f.send({ version: 1, patch: { ...valid, fields: { id: "block:other" } } });
  f.send({ version: 1, event: { event: "block.status", session: 42 } });
  f.send({ version: 1, id: 999, link: "down", engine: "typescript" });
  assert.strictEqual(f.cache.read(f.scope), board);
  assert.deepEqual(f.events, []);
  assert.equal(f.client.ready("board"), true);
  assert.deepEqual(f.diagnostics.map(diagnostic => diagnostic.frame), ["patch", "patch", "event", "link"]);
  f.send({ version: 1, event: { event: "block.status", session: "session:test" } });
  f.send({ version: 1, patch: valid });
  assert.equal(f.events.length, 1);
  assert.equal(f.cache.read(f.scope).blocks[0].name, "Updated");
});

test("versionless envelopes remain available to the legacy owner without relaxing current replies", async t => {
  const legacy = fixture(t, { legacy: true });
  const current = fixture(t);
  const { revision, ...legacyBoard } = example("board").reply.result;
  const old = legacy.client.requestEngine("board", { effort: "Fixture" });
  await legacy.discover();
  legacy.answer(legacyBoard);
  assert.deepEqual(await old, legacyBoard);
  legacy.send({ event: { event: "block.status", block: "block:worker" } });
  assert.equal(legacy.events.length, 1);

  const modern = current.client.requestEngine("board", { effort: "Fixture" });
  const rejected = assert.rejects(modern, error => error.cause instanceof EngineContractError);
  await current.discover();
  current.answer(legacyBoard, false);
  await rejected;
  current.send({ event: { event: "block.status", block: "block:worker" } });
  assert.equal(current.events.length, 0);
  assert.equal(current.diagnostics[0].frame, "event");
});
