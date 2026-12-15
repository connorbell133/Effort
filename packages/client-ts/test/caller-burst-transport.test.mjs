import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient, EngineRecoveryError, operations } from "@effort/client-ts";

test("the SDK keeps one durable caller burst ID across v1 aliases and a lost reply", async t => {
  const legacy = "burst.cli.create";
  const neutral = "burst.caller.create";
  const { promise: ready, resolve: signalReady } = Promise.withResolvers();
  const receipt = {
    operation: "burst.create", host: "local",
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:01Z",
    result: { effort: "Fixture", requestId: "durable-id", phase: "started",
      name: "Worker", block: "block:worker", label: "Worker", harness: "settled" },
  };
  const sent = [];
  let receive;
  const client = createClient({
    onState(up) { if (up) signalReady(); },
    connect(receiver) {
      receive = message => receiver.line(JSON.stringify(message));
      queueMicrotask(() => receive({ engine: "typescript", link: "up", version: 1 }));
      return {
        write(line) {
          const request = JSON.parse(line);
          sent.push(request);
          const reply = result => receive({ id: request.id, version: 1, result });
          queueMicrotask(() => {
            if (request.op === "ping") receive({
              id: request.id, result: { runtime: "typescript", protocol: { version: 1, operations } },
            });
            if (request.op === legacy) reply(receipt.result);
            if (request.op === neutral) receive({ engine: "typescript", link: "down", version: 1 });
            if (request.op === "operation.lookup") reply(receipt);
          });
        },
        close() {},
      };
    },
  });
  t.after(() => client.stop());
  client.start();
  await ready;
  const identity = { effort: "Fixture", mode: "effort", requestId: "durable-id", task: "Run checks" };
  const caller = { block: "block:caller", cwd: "/work/project" };
  const brief = { source: "file", text: "Original\r\n🐍\n" };
  const cli = { ...identity, ...caller, options: { profile: "fixture", name: "Worker" }, brief };
  const peer = { ...identity, caller, options: { name: "Worker", profile: "fixture" },
    brief: { text: brief.text, source: brief.source } };
  assert.deepEqual(await client.requestEngine(legacy, cli), receipt.result);
  let loss;
  await assert.rejects(client.requestEngine(neutral, peer), error => {
    assert.ok(error instanceof EngineRecoveryError);
    assert.equal(error.requestId, identity.requestId);
    loss = error;
    return error.code === "disconnected_after_dispatch";
  });
  assert.deepEqual(await loss.recover(), { status: "recovered", result: receipt.result, receipt });
  assert.deepEqual(sent.at(-1).params, { effort: identity.effort, requestId: identity.requestId });
  receive({ engine: "typescript", link: "up", version: 1 });
  for (const [op, params] of [
    [neutral, { ...peer, brief: { ...brief, text: "Changed" } }],
    [legacy, { ...cli, options: { name: "Worker", profile: "fixture" } }],
  ]) await assert.rejects(client.requestEngine(op, params), { code: "invalid_request", afterDispatch: false });
  assert.deepEqual(sent.filter(({ op }) => op === neutral || op === legacy).map(({ op, params }) => [op, params]),
    [[legacy, cli], [neutral, peer]]);
});
