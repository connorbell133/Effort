import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate as tick, setTimeout as delay } from "node:timers/promises";
import { canUseLegacyPath, createClient, EngineRecoveryError, operations, recoveryClassFor } from "@effort/client-ts";

const effort = "Fixture";
const requestId = "fixture-request";
const identity = { effort, requestId };
const revision = { host: "local", epoch: "original", sequence: 4, observedAt: "2026-01-01T00:00:00Z" };
const boardScope = { effort, host: "local", revision, retiredEpochs: ["retired"] };
const json = file => JSON.parse(readFileSync(new URL("../../../engine/protocol/" + file, import.meta.url)));
const manifest = json("operations-v1.json");
const example = (op, index = 0) => json(manifest[op].fixtures).accepted[index].reply.result;

function fixture(t) {
  const peers = [], calls = [];
  let connected;
  const client = createClient({
    retryMs: 1,
    connect(receiver) {
      const peer = {
        receiver,
        advertised: operations,
        pingCount: 0,
        send(message) { receiver.line(JSON.stringify(message)); },
        answer(result) { this.send({ id: calls.at(-1).id, version: 1, result }); },
      };
      peers.push(peer);
      connected?.(peer);
      return {
        write(line) {
          const frame = JSON.parse(line);
          if (frame.op === "ping") {
            peer.pingCount++;
            const result = { runtime: "typescript" };
            if (peer.advertised) result.protocol = { version: 1, operations: peer.advertised };
            queueMicrotask(() => peer.send({ id: frame.id, result }));
          } else calls.push(frame);
        },
        close() {},
      };
    },
  });
  function greet(peer, link = "up") { peer.send({ engine: "typescript", link, version: 1 }); }
  client.start();
  greet(peers[0]);
  t.after(() => client.stop());
  return {
    client, calls,
    get peer() { return peers.at(-1); },
    setLink(link) { greet(peers.at(-1), link); },
    async restart(link, advertised, afterClose) {
      const joined = new Promise(resolve => { connected = resolve; });
      peers.at(-1).receiver.closed();
      afterClose?.();
      const peer = await joined;
      connected = undefined;
      if (advertised !== undefined) peer.advertised = advertised;
      greet(peer, link);
      return peer;
    },
  };
}

function captureLoss(pending, expectedCode = "disconnected_after_dispatch") {
  return pending.then(() => assert.fail("Expected transport loss"), error => {
    assert.ok(error instanceof EngineRecoveryError, String(error));
    assert.equal(error.code, expectedCode);
    assert.equal(error.afterDispatch, true);
    assert.equal(canUseLegacyPath(error), false);
    return error;
  });
}

async function lose(f, op, params, link, advertised) {
  const lost = captureLoss(f.client.requestEngine(op, params));
  await tick();
  assert.equal(f.calls.at(-1).op, op);
  await f.restart(link, advertised);
  return lost;
}

const sent = (f, op, params) => {
  assert.equal(f.calls.at(-1).version, 1);
  assert.deepEqual([f.calls.at(-1).op, f.calls.at(-1).params], [op, params]);
};
const original = (f, op) => f.calls.filter(call => call.op === op);

test("the SDK recovery table follows the portable manifest for every operation", () => {
  assert.deepEqual(Object.fromEntries(operations.map(op => [op, recoveryClassFor(op)])),
    Object.fromEntries(Object.entries(manifest).map(([op, entry]) => [op, entry.recovery])));
});

test("a Board recovery reselects the original effort and checks its host and revision", async t => {
  const f = fixture(t);
  const oldPeer = f.peer;
  const params = { effort };
  const lost = captureLoss(f.client.requestEngine("board", params));
  params.effort = "Different";
  await tick();
  sent(f, "board", { effort });
  let recovering;
  const peer = await f.restart("up", operations, async () => {
    recovering = (await lost).recover({ board: boardScope });
  });
  await tick();
  assert.equal(peer.pingCount, 1, "the replacement owner is negotiated");
  sent(f, "board", { effort });
  assert.notEqual(f.calls[0].id, f.calls[1].id);
  oldPeer.send({ id: f.calls[1].id, version: 1, result: { host: "wrong" } });
  const board = example("board");
  peer.answer({ ...board, revision: { ...revision, sequence: 3 } });
  assert.deepEqual(await recovering, { status: "uncertain", action: "refresh-board" });

  const error = await lost;
  for (const candidate of [
    { name: effort, host: "other", revision: { ...revision, host: "other" } },
    { name: "Another", host: "local", revision },
    { name: effort, host: "local", revision: { ...revision, epoch: "retired" } },
  ]) {
    const invalid = error.recover({ board: boardScope });
    await tick();
    peer.answer({ ...board, ...candidate });
    assert.deepEqual(await invalid, { status: "uncertain", action: "refresh-board" });
  }
  const retry = error.recover({ board: boardScope });
  await tick();
  const snapshot = { ...board, revision: { ...revision, epoch: "replacement", sequence: 1 } };
  peer.answer(snapshot);
  assert.deepEqual(await retry, { status: "recovered", result: snapshot });
  const wrongName = error.recover();
  await tick();
  peer.answer({ ...snapshot, name: "Different" });
  assert.deepEqual(await wrongName, { status: "uncertain", action: "refresh-board" });
});

test("a Board details retry rejects a watermark for another effort before dispatch", async t => {
  const f = fixture(t);
  const error = await lose(f, "board.details", { effort });
  assert.deepEqual(await error.recover({ board: { ...boardScope, effort: "Different" } }),
    { status: "uncertain", action: "refresh-board" });
  assert.equal(f.peer.pingCount, 0);
  assert.equal(original(f, "board.details").length, 1);
});

test("a read retry retains cursor arguments and refuses a downgrade after dispatch", async t => {
  const f = fixture(t);
  const query = { effort, block: "block:selected", query: { log: "log-1", rev: 2, before: 8, limit: 2 } };
  const error = await lose(f, "terminal.history", query, "down");
  const retry = error.recover();
  await tick();
  sent(f, "terminal.history", query);
  const result = example("terminal.history");
  f.peer.answer(result);
  assert.deepEqual(await retry, { status: "recovered", result });

  f.setLink("up");
  const board = await lose(f, "board", { effort }, "up", null);
  assert.deepEqual(await board.recover(), { status: "uncertain", action: "retry-read" });
  assert.equal(original(f, "board").length, 1);
});

test("block diff retries the original scope without a live Rex link", async t => {
  const f = fixture(t);
  const params = { effort, block: "block:selected", recorded: true };
  const error = await lose(f, "block.diff", params, "down");
  params.block = "block:other";
  assert.equal(error.recoveryClass, "read");
  const retry = error.recover();
  await tick();
  sent(f, "block.diff", { effort, block: "block:selected", recorded: true });
  const result = { status: "ready", diff: { source: "jj", base: null, branch: null, files: [], note: null } };
  f.peer.answer(result);
  assert.deepEqual(await retry, { status: "recovered", result });
});

test("a lost Run reply requires confirmation and keeps the original command and request ID", async t => {
  const f = fixture(t);
  const scope = { effort, block: "block:source", command: "printf first\nprintf second", requestId: "window-attempt", requireCwd: true };
  const error = await lose(f, "window.run", { ...scope }, "up");
  assert.equal(error.recoveryClass, "receipted-write");
  assert.deepEqual(await error.recover(), { status: "uncertain", action: "confirm-scope" });
  assert.equal(original(f, "window.run").length, 1);
  const recovery = error.recover({ confirmRepeat: request => {
    assert.deepEqual(request, { operation: "window.run", params: scope });
    return true;
  } });
  await tick();
  sent(f, "window.run", scope);
  const result = { status: "done", value: { session: "session:fixture", block: "block:created" } };
  f.peer.answer(result);
  assert.deepEqual(await recovery, { status: "recovered", result });
});

test("idempotent repeat needs confirmation of the original scope and field values", async t => {
  const f = fixture(t);
  const params = { scope: { kind: "effort", effort }, key: "burst.profiles.worker", fields: { agent: "codex" } };
  const expected = structuredClone(params);
  const error = await lose(f, "settings.patch", params, "down");
  params.fields.agent = "changed";
  assert.deepEqual(await error.recover(), { status: "uncertain", action: "confirm-scope" });
  assert.deepEqual(await error.recover({ confirmRepeat: () => false }), { status: "uncertain", action: "confirm-scope" });
  assert.equal(original(f, "settings.patch").length, 1);
  const repeat = error.recover({ confirmRepeat: ({ operation, params }) => {
    assert.equal(operation, "settings.patch");
    assert.deepEqual(params, expected);
    params.fields.agent = "ignored mutation";
    return true;
  } });
  assert.equal(error.recover(), repeat, "simultaneous observers share one repeat");
  await tick();
  sent(f, "settings.patch", expected);
  const [row] = example("settings.patch");
  const result = [{ ...row, area: "Profile worker", key: "burst.profiles.worker.agent", value: "codex" }];
  f.peer.answer(result);
  assert.deepEqual(await repeat, { status: "recovered", result });
  assert.equal(original(f, "settings.patch").length, 2);
});

test("a repeat cannot use a confirmation from a lost connection", async t => {
  const f = fixture(t);
  const params = { effort, items: ["work"], forBlock: "block:selected" };
  const error = await lose(f, "checkout.hold", params);
  let accept;
  const confirmation = new Promise(resolve => { accept = resolve; });
  let inspected;
  const inspection = new Promise(resolve => { inspected = resolve; });
  const repeat = error.recover({ confirmRepeat: () => { inspected(); return confirmation; } });
  await inspection;
  await f.restart();
  accept(true);
  assert.deepEqual(await repeat, { status: "uncertain", action: "inspect-target" });
  assert.equal(original(f, "checkout.hold").length, 1);
});

test("a write-shaped repeat cannot dispatch after its recovery deadline", async t => {
  const f = fixture(t);
  const params = { ...identity, block: "block:target", keys: ["enter"] };
  const error = await lose(f, "terminal.key", params);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const timeoutMs = 10_000;
  const outcome = await error.recover({ timeoutMs, confirmRepeat: () => {
    now = timeoutMs;
    return true;
  } });
  assert.deepEqual(outcome, { status: "uncertain", action: "inspect-target" });
  assert.equal(original(f, "terminal.key").length, 1);
});

test("burst recovery reconciles by original effort and durable ID without dispatching another launch", async t => {
  const f = fixture(t);
  const error = await lose(f, "burst.create", { ...identity, task: "Launch exactly one" }, "down");
  assert.equal(error.requestId, requestId);
  assert.equal(error.recoveryClass, "receipted-write");
  const { evidence, ...receiptTemplate } = example("operation.lookup");
  const receiptOf = result => ({ ...receiptTemplate, result });
  const started = { ...example("burst.create"), ...identity };
  for (const [reply, expected] of [
    [null, { status: "missing", action: "check-receipt" }],
    [receiptOf({ ...example("burst.create", 2), ...identity }), { status: "pending", action: "check-receipt" }],
    [receiptOf({ ...receiptTemplate.result, ...identity }), { status: "uncertain", action: "inspect-target" }],
    [receiptOf({ ...started, effort: "Another" }), { status: "uncertain", action: "inspect-target" }],
    [receiptOf({ ...started, requestId: "wrong" }), { status: "uncertain", action: "inspect-target" }],
  ]) {
    const lookup = error.recover();
    await tick();
    sent(f, "operation.lookup", identity);
    f.peer.answer(reply);
    const outcome = await lookup;
    assert.deepEqual({ status: outcome.status, action: outcome.action }, expected);
    if (expected.status === "pending") assert.deepEqual(outcome.evidence, reply);
  }
  for (const result of [
    { ...identity, phase: "failed", message: "Admission denied." },
    { ...identity, phase: "started", block: "block:new", name: "Worker", label: "Worker", harness: "settled" },
  ]) {
    const confirmed = error.recover();
    await tick();
    const receipt = receiptOf(result);
    f.peer.answer(receipt);
    assert.deepEqual(await confirmed, { status: "recovered", result, receipt });
  }
  assert.equal(original(f, "burst.create").length, 1);
});

test("provisioning recovery reads evidence and recorder recovery retains the original caller block", async t => {
  const f = fixture(t);
  const originalParams = { host: "local", session: "session:fixture", requestId };
  const error = await lose(f, "effort.init", originalParams, "down");
  const retry = error.recover();
  await tick();
  sent(f, "provisioning.lookup", { requestId });
  const receipt = { operation: "effort.init", requestId, phase: "complete",
    effort: { host: "local", name: effort, session: "session:fixture", path: "/fixture/efforts/Fixture.json" } };
  f.peer.answer(receipt);
  assert.deepEqual(await retry, { status: "recovered", result: receipt, receipt });
  assert.equal(original(f, "effort.init").length, 1);
  assert.equal(original(f, "provisioning.resume").length, 0);

  f.setLink("up");
  const recordError = await lose(f, "recorder.request", { ...identity, block: "block:caller", pr: "demo/repo#7" });
  const recovered = recordError.recover();
  await tick();
  sent(f, "recorder.lookup", { ...identity, operation: "recorder.request", block: "block:caller" });
  const result = { status: "requested", pr: "demo/repo#7", recorder: "recorder", message: "Requested." };
  const recorderReceipt = { operation: "recorder.request", requestId, result };
  f.peer.answer(recorderReceipt);
  assert.deepEqual(await recovered, { status: "recovered", result, receipt: recorderReceipt });

  const unreceipted = await lose(f, "recorder.request", { effort, block: "block:caller", pr: "demo/repo#7" });
  assert.deepEqual(await unreceipted.recover(), { status: "uncertain", action: "inspect-target" });
  assert.equal(original(f, "recorder.lookup").length, 1);
});

test("a recent receipt ID cannot identify changed inputs after an owner restart", async t => {
  const f = fixture(t);
  const params = { ...identity, task: "Original task." };
  const error = await lose(f, "burst.create", params);
  await assert.rejects(f.client.requestEngine("burst.create", { ...params, task: "Different task." }),
    { code: "invalid_request", afterDispatch: false });
  assert.equal(original(f, "burst.create").length, 1);
  const lookup = error.recover();
  await tick();
  sent(f, "operation.lookup", identity);
  f.peer.answer(null);
  assert.deepEqual(await lookup, { status: "missing", action: "check-receipt" });
});

test("a write-shaped same-ID lookup requires explicit confirmation and preserves uncertainty", async t => {
  const f = fixture(t);
  const params = { ...identity, block: "block:target", keys: ["enter"] };
  const error = await lose(f, "terminal.key", params);
  assert.deepEqual(await error.recover(), { status: "uncertain", action: "confirm-scope" });
  const lookup = error.recover({ confirmRepeat: () => true });
  await tick();
  sent(f, "terminal.key", params);
  const result = { status: "in_progress", message: "Original worker still running." };
  f.peer.answer(result);
  assert.deepEqual(await lookup, { status: "pending", action: "check-receipt", evidence: result });
  assert.equal(original(f, "terminal.key").length, 2);
});

test("uncertain external effects and long-running work never replay after an owner restart", async t => {
  const f = fixture(t);
  const uncertain = await lose(f, "block.send", { effort, block: "block:target", text: "One message." });
  assert.deepEqual(uncertain.originalParams, { effort, block: "block:target", text: "One message." });
  assert.deepEqual(await uncertain.recover({ confirmRepeat: () => true }), { status: "uncertain", action: "inspect-target" });
  assert.equal(original(f, "block.send").length, 1);

  const controller = new AbortController();
  const updates = [];
  const wait = captureLoss(f.client.requestEngine("signal.wait", { effort, target: "block:target", until: "done", timeout: 60 },
    controller.signal, { onProgress: item => updates.push(item) }));
  await tick();
  const progress = { kind: "progress", text: "Observing selected block." };
  f.peer.send({ id: f.calls.at(-1).id + 1, version: 1, progress: { kind: "progress", text: "Other request" } });
  f.peer.send({ id: f.calls.at(-1).id, version: 1, progress });
  controller.abort();
  await f.restart();
  const lost = await wait;
  assert.deepEqual(updates, [progress]);
  assert.deepEqual(lost.progress, progress);
  assert.deepEqual(await lost.recover(), { status: "uncertain", action: "inspect-status", evidence: progress });
  assert.equal(original(f, "signal.wait").length, 1);
});

test("an unreachable owner and request deadline preserve the original dispatch error", async t => {
  const f = fixture(t);
  const lost = captureLoss(f.client.requestEngine("block.send", { effort, block: "block:target", text: "One message." },
    undefined, { timeoutMs: 10 }), "timeout_after_dispatch");
  assert.deepEqual(await (await lost).recover(), { status: "uncertain", action: "inspect-target" });
  const error = await lose(f, "board", { effort }, "down");
  const [outcome] = await Promise.all([error.recover({ timeoutMs: 10 }), delay(20)]);
  assert.deepEqual(outcome, { status: "uncertain", action: "retry-read" });
  assert.equal(original(f, "board").length, 1);
});
