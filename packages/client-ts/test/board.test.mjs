import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createBoardCache, createClient } from "../dist/index.js";

const effort = "Shared";
function board(host, epoch, sequence) {
  return {
    name: effort, session: effort, host, orchestrator: null, blocks: [{ id: "block:example", state: "idle" }],
    inbox: [], prs: [], tickets: [], at: "2026-12-13T10:00:00Z",
    ...(epoch ? { revision: { host, epoch, sequence, observedAt: "2026-12-13T10:00:00Z" } } : {}),
  };
}
test("a gap, disconnect or restart can refresh just the affected host", () => {
  const cache = createBoardCache();
  const local = { host: "local", effort };
  const remote = { host: "studio", effort };
  const healthy = board("studio", "r", 7);
  const initial = board("local", "a", 4);
  cache.snapshot(local, initial);
  cache.snapshot(remote, healthy);
  assert.equal(cache.patch(local, { effort, fields: { prs_at: null }, revision: board("local", "a", 6).revision }).status, "refresh");
  assert.equal(cache.patch(local, { effort, home: board("local", "b", 1), revision: board("local", "b", 1).revision }).status, "refresh");
  assert.equal(cache.read(local), initial);
  assert.equal(cache.read(remote), healthy);
  const next = board("local", "b", 2);
  cache.snapshot(local, next);
  assert.equal(cache.patch(local, { effort, home: initial, revision: initial.revision }).status, "ignored");
  assert.equal(cache.patch(local, { effort, home: board("local", "b", 1), revision: board("local", "b", 1).revision }).status, "ignored");
  assert.equal(cache.patch(local, { effort, fields: { prs_at: "unknown" } }).status, "refresh");
  assert.equal(cache.patch(local, { effort, block: "block:example", fields: { state: "working" }, revision: board("local", "b", 3).revision }).status, "applied");
  assert.equal(cache.read(local).blocks[0].state, "working");
  assert.equal(cache.read(remote), healthy);
  cache.snapshot(local, board("local"), { fromLegacyReconnect: true });
  assert.equal(cache.patch(local, { effort, fields: { prs_at: null } }).status, "applied");
});

test("closing summary watermarks refresh only the affected cached Board", () => {
  const cache = createBoardCache();
  const scope = { host: "local", effort };
  const initial = board("local", "a", 4);
  cache.snapshot(scope, initial);

  const summary = { name: effort, closed: true };
  const ahead = board("local", "a", 5).revision;
  assert.deepEqual(cache.patch(scope, { summary, boardRevision: ahead }), { status: "refresh", board: initial });
  assert.equal(cache.read(scope), initial);
  assert.deepEqual(cache.patch(scope, { summary, boardRevision: initial.revision }), { status: "ignored", board: initial });
  assert.deepEqual(cache.patch(scope, { summary, boardRevision: board("studio", "a", 5).revision }), { status: "ignored", board: initial });
  assert.deepEqual(cache.patch(scope, { summary: { name: "Other" }, boardRevision: ahead }), { status: "ignored", board: initial });
  assert.deepEqual(cache.patch(scope, { summary }), { status: "ignored", board: initial });
});

test("subscriptions distinguish Rex loss and permit lookup until the engine disconnects", async () => {
  let receiver;
  const commands = [], observations = [], patches = [];
  const client = createClient({
    connect(connection) {
      receiver = connection;
      return {
        write(line) {
          const message = JSON.parse(line);
          commands.push(message.op);
          if (message.op === "ping") {
            receiver.line(JSON.stringify({ id: message.id, result: { runtime: "typescript", protocol: { version: 1, operations: ["operation.lookup"] } } }));
          }
        },
        close() {},
      };
    },
    retryMs: 10_000,
  });
  const dispose = client.subscribe({ onConnectionState: state => observations.push(state), onPatch: item => patches.push(item) });
  client.start();
  try {
    assert.equal(client.connectionState(), "disconnected");
    receiver.line('{"engine":"typescript","link":"up"}');
    receiver.line('{"patch":{"effort":"Shared","fields":{}}}');
    receiver.line('{"engine":"typescript","link":"down"}');
    assert.equal(client.connectionState(), "rex-down");
    assert.equal(client.ready("board"), false);
    assert.equal(client.ready("operation.lookup"), true);
    const lookup = client.requestEngine("operation.lookup", { effort, requestId: "known" });
    const rejected = assert.rejects(lookup, { code: "disconnected_after_dispatch" });
    await setImmediate();
    receiver.closed();
    await rejected;
    assert.deepEqual(commands, ["ping", "operation.lookup"]);
    assert.deepEqual(observations, ["ready", "rex-down", "disconnected"]);
    assert.equal(patches.length, 1);
    dispose();
    client.stop();
    assert.deepEqual(observations, ["ready", "rex-down", "disconnected"]);
  } finally { client.stop(); }
});
