import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { canUseLegacyPath, createClient, EngineError } from "@effort/client-ts";
import { socketTransport } from "@effort/client-ts/node";

const [socket, corpus] = process.argv.slice(2);
const read = file => JSON.parse(readFileSync(join(corpus, file), "utf8"));
const manifest = read("operations-v1.json");
const example = op => read(manifest[op].fixtures).accepted[0];
const stream = read("board-stream-v1.fixtures.json");
const board = stream.snapshots[0];
const patch = stream.events.find(event => event.outcome === "apply" && event.message).message.patch;
const check = example("burst.check"), launch = example("burst.create"), lookup = example("operation.lookup");
let observedPatch;
const client = createClient({
  connect: socketTransport(socket), onPatch: update => { observedPatch = update; }, retryMs: 40, timeoutMs: 3000,
});

async function until(condition, label) {
  const deadline = Date.now() + 10_000;
  while (!condition() && Date.now() < deadline) await delay(20);
  assert.ok(condition(), "Timed out waiting for " + label);
}

client.start();
try {
  await until(() => client.ready("board"), "the substitute host");
  assert.deepEqual(await client.requestEngine("board", { effort: board.name }), board, "Board result mismatch");
  await until(() => observedPatch, "the public Board patch");
  assert.deepEqual(observedPatch, patch);
  assert.deepEqual(await client.requestEngine("burst.check", check.request.params), check.reply.result);
  await assert.rejects(client.requestEngine("portfolio", {}), error =>
    error instanceof EngineError && error.code === "unsupported_operation" && canUseLegacyPath(error) && !error.afterDispatch);
  await assert.rejects(client.requestEngine("burst.create", launch.request.params, undefined, { timeoutMs: 5000 }), error =>
    error instanceof EngineError && error.code === "disconnected_after_dispatch" && error.afterDispatch && !canUseLegacyPath(error));
  await until(() => client.ready("operation.lookup"), "an identified host after reconnect");
  assert.equal(client.ready("board"), false, "The substitute host reconnects with Rex down");
  const receipt = await client.requestEngine("operation.lookup", lookup.request.params);
  assert.deepEqual(receipt, lookup.reply.result);
  assert.equal(receipt.result.requestId, launch.request.params.requestId);
  console.log(JSON.stringify({ boardPatch: true, preflight: true, lostReply: true, receiptPhase: receipt.result.phase, rexDown: true }));
} finally {
  client.stop();
}
