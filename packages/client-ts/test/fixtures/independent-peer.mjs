import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { canUseLegacyPath, createBoardCache, createClient, EngineError, EngineRecoveryError } from "@effort/client-ts";
import { socketTransport } from "@effort/client-ts/node";

const [socket, corpus] = process.argv.slice(2);
const read = file => JSON.parse(readFileSync(join(corpus, file), "utf8"));
const manifest = read("operations-v1.json");
const example = op => read(manifest[op].fixtures).accepted[0];
const stream = read("board-stream-v1.fixtures.json");
const board = stream.events.find(step => step.snapshot?.blocks.length).snapshot;
const patch = stream.events.find(step => step.message?.patch?.block === board.blocks[0].id && step.outcome === "apply").message.patch;
const live = board.blocks[0].id;
const archived = example("archived").reply.result[0].id;
const check = example("burst.check"), launch = example("burst.create");
const scope = { host: board.host, effort: board.name };
const cache = createBoardCache();
const patches = [], events = [];
const client = createClient({
  connect: socketTransport(socket), onPatch: update => patches.push(update), onEvent: event => events.push(event),
  retryMs: 40, timeoutMs: 3000,
});
const scoped = (op, params = {}) => client.requestEngine(op, { effort: scope.effort, ...params });

async function until(condition, label) {
  const deadline = Date.now() + 10_000;
  while (!condition() && Date.now() < deadline) await delay(20);
  assert.ok(condition(), "Timed out waiting for " + label);
}

async function verifyDiscoveryAndRefusals() {
  const peer = createConnection(socket);
  const lines = createInterface({ input: peer });
  let id = 0;
  const next = lines[Symbol.asyncIterator]();
  async function read() {
    const { value, done } = await next.next();
    assert.equal(done, false, "The host closed before answering");
    return JSON.parse(value);
  }
  async function exchange(frame) {
    peer.write(JSON.stringify({ ...frame, id: ++id }) + "\n");
    const reply = await read();
    assert.equal(reply.id, id);
    return reply;
  }
  try {
    await once(peer, "connect");
    assert.deepEqual(await read(), stream.linkAndRex.find(frame => frame.link === "up"));
    const { result } = await exchange({ op: "ping" });
    assert.equal(result.runtime, "typescript");
    assert.equal(result.protocol.version, 1);
    assert.deepEqual(result.protocol.operations, [
      "portfolio", "board", "caller.resolve", "archived", "terminal.history", "terminal.capture",
      "burst.check", "burst.create", "operation.lookup", "checkout.touched",
    ]);
    for (const [frame, code] of [
      [{ version: 2, op: "burst.create", params: { ...launch.request.params, effort: scope.effort } }, "unsupported_version"],
      [{ version: 1, op: "block.send", params: { effort: scope.effort, block: live, text: "Refuse" } }, "unsupported_operation"],
      [{ version: 1, op: "burst.create", params: { ...launch.request.params, effort: scope.effort, approved: true } }, "invalid_request"],
      [{ version: 1, op: "burst.create", params: { ...launch.request.params, effort: "Other" } }, "operation_failed"],
    ]) {
      const refusal = await exchange(frame);
      assert.equal(refusal.version, 1);
      assert.equal(refusal.code, code);
      assert.equal(typeof refusal.error, "string");
      assert.ok(!("result" in refusal));
    }
    return result.protocol.operations;
  } finally {
    lines.close();
    peer.destroy();
  }
}

async function restartOwner() {
  const ready = once(process, "message");
  process.send("restart");
  const [message] = await ready;
  assert.equal(message, "restored");
}

const tamper = process.argv.includes("--tamper");
const capabilities = tamper ? [] : await verifyDiscoveryAndRefusals();
client.start();
try {
  await until(() => client.ready("board"), "the substitute host");
  if (!tamper) {
    // Resolve terminal reads before requesting a Board, as a fresh gateway does.
    assert.deepEqual(await client.requestEngine("caller.resolve", { block: live }), { effort: scope.effort, block: live });
    assert.equal(await client.requestEngine("caller.resolve", { block: archived }), null);
    assert.ok((await client.requestEngine("portfolio", {})).some(row => row.name === scope.effort));
    assert.ok((await scoped("archived")).some(row => row.id === archived));
    for (const block of [live, archived]) {
      const capture = example("terminal.capture").reply.result;
      const history = example("terminal.history").reply.result;
      assert.deepEqual(await scoped("terminal.capture", { block, lines: 60 }), {
        ...capture, block, text: capture.text + " (" + block + ")",
      });
      assert.deepEqual(await scoped("terminal.history", { block, query: { limit: 20 } }), {
        ...history, log: history.log + "/" + block,
      });
    }
    await assert.rejects(scoped("terminal.capture", { block: "block:wrong-scope", lines: 60 }), { code: "operation_failed" });
  }
  const initial = await scoped("board");
  assert.match(initial.revision.epoch, /^[0-9a-f-]{36}$/);
  assert.deepEqual(initial, { ...board, revision: { ...board.revision, epoch: initial.revision.epoch } }, "Board result mismatch");
  cache.snapshot(scope, initial);
  await until(() => patches.some(update => "summary" in update) && events.length, "the public Board patch, summary and Rex event");
  assert.deepEqual(patches[0], { ...patch, revision: { ...patch.revision, epoch: initial.revision.epoch } });
  for (const update of patches) cache.patch(scope, update);
  assert.equal(cache.read(scope).blocks[0].now, patch.fields.now);
  assert.equal(events[0].block, live);
  assert.equal(events[0].session, example("caller.resolve").request.params.session);
  assert.deepEqual(await scoped("burst.check", { profile: check.request.params.profile }), check.reply.result);
  const touched = {
    ...example("checkout.touched").request.params,
    block: live, session: "fixture-thread", files: [join(board.blocks[0].cwd, "src", "example")],
  };
  assert.deepEqual(await client.requestEngine("checkout.touched", touched), example("checkout.touched").reply.result);
  const denied = await client.requestEngine("checkout.touched", { ...touched, files: [board.blocks[0].cwd + "/src/./denied"] });
  assert.equal(denied.status, "done");
  assert.equal(JSON.parse(denied.output).hookSpecificOutput.permissionDecision, "deny");
  for (const wrong of [{ files: ["/outside/src/example"] }, { block: "block:unknown" }, { session: "other-thread" }]) {
    await assert.rejects(client.requestEngine("checkout.touched", { ...touched, ...wrong }), { code: "operation_failed" });
  }
  await assert.rejects(scoped("block.send", { block: live, text: "Refuse before dispatch" }), error =>
    error instanceof EngineError && error.code === "unsupported_operation" && canUseLegacyPath(error) && !error.afterDispatch);
  const params = { ...launch.request.params, effort: scope.effort };
  let failure;
  await assert.rejects(client.requestEngine("burst.create", params, undefined, { timeoutMs: 5000 }), error => {
    failure = error;
    return error instanceof EngineRecoveryError && error.code === "disconnected_after_dispatch" && error.afterDispatch && !canUseLegacyPath(error);
  });
  const launchPatch = patches.find(update => "home" in update && update.home.blocks.some(row => row.id === launch.reply.result.block));
  assert.ok(launchPatch, "The Board update survived the lost launch reply");
  assert.equal(cache.patch(scope, launchPatch).status, "applied");
  await restartOwner();
  await until(() => client.ready("operation.lookup"), "an identified host after reconnect");
  assert.equal(client.ready("board"), false, "The substitute host reconnects with Rex down");
  const recovery = await failure.recover();
  assert.equal(recovery.status, "recovered");
  assert.deepEqual(recovery.result, { ...launch.reply.result, effort: scope.effort });
  assert.equal(recovery.receipt.operation, "burst.create");
  await until(() => client.ready("board") && patches.filter(update => "summary" in update).length === 2, "Rex restored in the new owner epoch");
  const watermark = patches.at(-1);
  assert.equal(cache.patch(scope, watermark).status, "refresh");
  const refreshed = await scoped("board");
  assert.notEqual(refreshed.revision.epoch, initial.revision.epoch);
  assert.ok(cache.snapshot(scope, refreshed).blocks.some(row => row.id === recovery.result.block));
  assert.equal(await client.requestEngine("operation.lookup", { effort: "Other", requestId: params.requestId }), null);
  console.log(JSON.stringify({
    capabilities, boardPatch: true, summary: true, rexEvent: true, newEpoch: true,
    freshTerminalReads: true, preflight: true, hookWireResponses: true, lostReply: true,
    receiptPhase: recovery.result.phase, rexDown: true,
  }));
} finally {
  client.stop();
  process.disconnect?.();
}
