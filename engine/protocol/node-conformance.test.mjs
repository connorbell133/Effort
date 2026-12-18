import "./portable.test.mjs";
import "./negotiation-compatibility.test.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ENGINE_PROTOCOL_VERSION, EngineError, engineCapabilities, engineOperationNeedsRex, engineRejection, rexEvent, validateEngineRequest,
} from "../node/src/shared/engineProtocol.ts";

const json = name => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const schema = json("./wire-v1.schema.json").$defs;
const fixtures = json("./wire-v1.fixtures.json");

test("the published v1 inventory matches the engine capabilities", () => {
  assert.equal(schema.version.const, ENGINE_PROTOCOL_VERSION);
  assert.deepEqual(schema.request.properties.op.enum, engineCapabilities.operations);
  assert.equal(schema.capabilities.properties.traceContext.const, engineCapabilities.traceContext);
  for (const code of schema.rejection.properties.code.enum) assert.equal(engineRejection(code), code);
});

test("portable request examples match the engine validator", () => {
  for (const request of fixtures.acceptedRequests) assert.deepEqual(validateEngineRequest(request), request);
  for (const { request, code } of fixtures.rejectedRequests) {
    assert.throws(() => validateEngineRequest(request), error => error instanceof EngineError && error.code === code);
  }
});

test("portable replies and pushes use the current v1 envelope", () => {
  for (const reply of fixtures.replies) {
    assert.equal(reply.version, ENGINE_PROTOCOL_VERSION);
    assert.ok(Object.hasOwn(reply, "result") !== Object.hasOwn(reply, "error"));
    if (Object.hasOwn(reply, "error")) assert.equal(engineRejection(reply.code), reply.code);
  }
  for (const push of fixtures.pushes) {
    assert.equal(push.version, ENGINE_PROTOCOL_VERSION);
    if (Object.hasOwn(push, "event")) assert.ok(rexEvent(push.event));
  }
});

for (const [op, contract] of Object.entries(json("./operations-v1.json"))) {
  test(op + " contract matches Node capabilities and rejection codes", () => {
    assert.equal(contract.version, ENGINE_PROTOCOL_VERSION);
    assert.ok(engineCapabilities.operations.includes(contract.advertise));
    assert.equal(contract.needsRex, engineOperationNeedsRex(op));
    const { accepted, rejected } = json(contract.fixtures);
    for (const { request } of accepted) assert.deepEqual(validateEngineRequest(request), request);
    for (const { request, code } of rejected) {
      assert.throws(() => validateEngineRequest(request), error => error instanceof EngineError && error.code === code);
    }
  });
}

test("the Node read observer accepts only its portable readonly requests", async () => {
  const { parseObserverRequest } = await import("../node/src/shared/observerProtocol.ts");
  const { accepted, rejected } = json("observer-v1.fixtures.json");
  assert.throws(() => parseObserverRequest({ id: 42, op: "project.folders", params: { path: null } }), /unsupported read operation/);
  for (const { request } of accepted) assert.deepEqual(parseObserverRequest(request), request);
  for (const { request, reply } of rejected) {
    assert.throws(() => parseObserverRequest(request), { message: reply.error });
  }
});
