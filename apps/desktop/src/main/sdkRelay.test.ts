import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { canUseLegacyPath } from "@effort/client-ts";
import { sdkRelay } from "./sdkRelay.ts";

const at = "2026-12-13T00:00:00Z";
const traceparent = "00-00000000000000000000000000000001-0000000000000001-01";
const preview = { agent: "codex", kind: "codex", model: null, model_source: "default",
  skills: [], unavailable: [], discoverable: [] };

const fixture = String.raw`
const assert = require("node:assert/strict");
const { createInterface } = require("node:readline");
const supportLaunch = process.argv[1] === "current";
const reply = message => process.stdout.write(JSON.stringify(message) + "\n");
const state = link => reply({ version: 1, engine: "typescript", link });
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
    reply({ id, version: 1, result: { name: params.effort, session: "session:fixture", host: "local", orchestrator: null,
      blocks: [], inbox: [], prs: [], tickets: [], at: ${JSON.stringify(at)} } });
    reply({ version: 1, patch: { effort: params.effort, fields: {} } });
  } else if (op === "burst.check") {
    assert.equal(traceparent, ${JSON.stringify(traceparent)});
    reply({ id, version: 1, result: ${JSON.stringify(preview)} });
  } else if (op === "burst.create") {
    assert.equal(++creates, 1);
    request = { effort: params.effort, requestId: params.requestId };
    state("down");
  } else if (op === "operation.lookup") {
    assert.deepEqual(params, request);
    reply({ id, version: 1, result: {
      host: "local", createdAt: ${JSON.stringify(at)}, updatedAt: ${JSON.stringify(at)},
      operation: "burst.create", result: { ...request, phase: "uncertain", message: "Fixture lost acknowledgement" },
      evidence: { rexBlock: "unavailable" },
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
    assert.deepEqual(await client.requestEngine("burst.check", { effort: "Example" }, undefined, { traceparent }), preview);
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
      host: "local", createdAt: at, updatedAt: at,
      operation: "burst.create", result: { effort: params.effort, requestId: params.requestId,
        phase: "uncertain", message: "Fixture lost acknowledgement" },
      evidence: { rexBlock: "unavailable" },
    });
  });
});

test("the desktop relay allows compatibility only before unsupported launch dispatch", { timeout: 7000 }, async () => {
  await withRelay("older", async client => {
    await assert.rejects(client.requestEngine("burst.create", { effort: "Example", requestId: "stable", task: "Fixture" }),
      error => error instanceof sdkRelay.error && error.code === "unsupported_operation" && canUseLegacyPath(error));
  });
});
