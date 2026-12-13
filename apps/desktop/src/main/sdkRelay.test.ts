import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { canUseLegacyPath } from "@effort/client-ts";
import { sdkRelay } from "./sdkRelay.ts";

const fixture = String.raw`
const { createInterface } = require("node:readline");
const supportLaunch = process.argv[1] === "current";
const reply = message => process.stdout.write(JSON.stringify(message) + "\n");
const state = link => reply({ engine: "typescript", link });
state("up");
let creates = 0;
let request;
createInterface({ input: process.stdin }).on("line", line => {
  const { id, op, params, traceparent } = JSON.parse(line);
  if (op === "ping") {
    reply({ id, result: { runtime: "typescript", protocol: {
      version: 1, operations: supportLaunch ? ["board", "burst.check", "burst.create", "operation.lookup"] : ["board"],
      traceContext: "w3c",
    } } });
  } else if (op === "board") {
    reply({ id, version: 1, result: { name: params.effort } });
    reply({ patch: { effort: params.effort, fields: {} } });
  } else if (op === "burst.check") {
    reply({ id, version: 1, result: { traceparent } });
  } else if (op === "burst.create") {
    creates++;
    request = params;
    state("down");
  } else if (op === "operation.lookup") {
    reply({ id, version: 1, result: {
      operation: "burst.create", result: { ...request, phase: "uncertain", message: "Fixture lost acknowledgement" },
      evidence: { rexBlock: "unavailable" }, creates,
    } });
  }
});
`;

async function withRelay(owner: "current" | "older", run: (client: ReturnType<typeof sdkRelay.connect>, patches: unknown[]) => Promise<void>) {
  const relay = spawn(process.execPath, ["--eval", fixture, owner], { stdio: ["pipe", "pipe", "inherit"] });
  const closed = once(relay, "close", { signal: AbortSignal.timeout(5000) });
  const patches: unknown[] = [];
  let ready = () => {};
  const up = new Promise<void>(resolve => { ready = resolve; });
  const client = sdkRelay.connect({ start: () => relay, onEvent() {},
    onPatch: patch => patches.push(patch), onState: up => { if (up) ready(); } });
  client.start();
  try {
    await up;
    await run(client, patches);
  } finally {
    client.stop();
    assert.deepEqual(await closed, [0, null], "stop closes relay stdin");
  }
}

test("the desktop relay discovers typed operations, streams Board changes and looks up after Rex loss", { timeout: 7000 }, async () => {
  await withRelay("current", async (client, patches) => {
    assert.equal((await client.requestEngine("board", { effort: "Example" })).name, "Example");
    const traceparent = "00-00000000000000000000000000000001-0000000000000001-01";
    assert.deepEqual(await client.requestEngine("burst.check", { effort: "Example" }, undefined, { traceparent }), { traceparent });
    assert.deepEqual(patches, [{ effort: "Example", fields: {} }]);

    const params = { effort: "Example", requestId: "stable", task: "Local fixture task" };
    await assert.rejects(client.requestEngine("burst.create", params), error => {
      assert.ok(error instanceof sdkRelay.error && error.afterDispatch);
      assert.equal(error.code, "disconnected_after_dispatch");
      assert.equal(canUseLegacyPath(error), false);
      return true;
    });
    assert.equal(client.ready("burst.create"), false);
    assert.equal(client.ready("operation.lookup"), true);
    const receipt = await client.requestEngine("operation.lookup", { effort: params.effort, requestId: params.requestId });
    assert.deepEqual(receipt, {
      operation: "burst.create", result: { ...params, phase: "uncertain", message: "Fixture lost acknowledgement" },
      evidence: { rexBlock: "unavailable" }, creates: 1,
    });
  });
});

test("the desktop relay allows compatibility only before unsupported launch dispatch", { timeout: 7000 }, async () => {
  await withRelay("older", async client => {
    await assert.rejects(client.requestEngine("burst.create", { effort: "Example", requestId: "stable", task: "Fixture" }),
      error => error instanceof sdkRelay.error && error.code === "unsupported_operation" && canUseLegacyPath(error));
  });
});
