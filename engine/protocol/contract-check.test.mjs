import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { openContract } from "../../packages/client-ts/scripts/contract-schema.mjs";
import { wireOperationMetadata, wireOperations, wireRejections, wireVersion } from "../../packages/client-ts/src/contract.generated.ts";
import { engineCapabilities, engineOperationNeedsRex, engineRejection, rexEvent, validateEngineRequest } from "../node/src/shared/engineProtocol.ts";
import { classifyRequest, matchesContract } from "./contract-check.mjs";

const contract = openContract(fileURLToPath(new URL("./", import.meta.url)));

test("the checker rejects unsupported keywords in nested schema definitions", () => {
  const schema = { type: "object", properties: { name: { type: "string", maxLength: 5 } } };
  assert.throws(() => matchesContract(contract, schema, { name: "Fixture" }), /Unsupported contract schema keyword: maxLength/);
});

function nodeRejection(frame) {
  try {
    validateEngineRequest(frame);
    return null;
  } catch (error) {
    return error.code ?? assert.fail(error);
  }
}

test("Node capabilities and request validation agree with the portable contract", () => {
  assert.equal(engineCapabilities.version, wireVersion);
  assert.deepEqual(engineCapabilities.operations, [...wireOperations]);
  assert.equal(engineCapabilities.traceContext, contract.wire.capabilities.properties.traceContext.const);
  assert.equal(engineCapabilities.upkeepFinishedOnly, contract.wire.capabilities.properties.upkeepFinishedOnly.const);
  assert.equal(engineCapabilities.sendRefusals, contract.wire.capabilities.properties.sendRefusals.const);
  for (const code of wireRejections) assert.equal(engineRejection(code), code);
  for (const [op, metadata] of Object.entries(wireOperationMetadata)) {
    assert.equal(engineOperationNeedsRex(op), metadata.needsRex, op);
    const { accepted, rejected } = contract.read(metadata.fixtures);
    for (const { request, reply } of accepted) {
      assert.equal(classifyRequest(contract, request), null, op);
      assert.equal(nodeRejection(request), null, op);
      assert.ok(matchesContract(contract, contract.wire.result, reply), op);
      assert.equal(reply.id, request.id, op);
      assert.ok(matchesContract(contract, { $ref: metadata.result }, reply.result), op);
    }
    for (const { request, code } of rejected) {
      assert.equal(classifyRequest(contract, request), code, op);
      assert.equal(nodeRejection(request), code, op);
    }
    const [example] = accepted;
    const unexpected = { ...example.request, params: { ...example.request.params, futureUnknownParam: true } };
    assert.equal(nodeRejection(unexpected), classifyRequest(contract, unexpected), op + " unknown parameter");
    for (const name of Object.keys(example.request.params)) {
      const params = { ...example.request.params };
      delete params[name];
      const missing = { ...example.request, params };
      assert.equal(nodeRejection(missing), classifyRequest(contract, missing), op + " omitted " + name);
    }
  }
  const { rejectedRequests } = contract.read("wire-v1.fixtures.json");
  for (const { request, code } of rejectedRequests) {
    assert.equal(classifyRequest(contract, request), code);
    assert.equal(nodeRejection(request), code);
  }
  const rejectedWait = { version: 1, id: 1, op: "pr.checks", params: { effort: "Fixture", wait: true } };
  assert.equal(classifyRequest(contract, rejectedWait), "invalid_request");
  assert.equal(nodeRejection(rejectedWait), "invalid_request");
});

test("the portable result and push schemas reject malformed payloads", () => {
  for (const [op, { fixtures, result }] of Object.entries(wireOperationMetadata)) {
    for (const value of contract.read(fixtures).invalidResults) {
      assert.ok(!matchesContract(contract, { $ref: result }, value), op);
    }
  }

  const { pushes } = contract.read("wire-v1.fixtures.json");
  const { events, invalidPatches, linkAndRex } = contract.read("board-stream-v1.fixtures.json");
  const { event, link, patch, progress } = contract.wire;
  for (const frame of [...pushes, ...linkAndRex, ...events.flatMap(step => step.message ? [step.message] : [])]) {
    const schema = frame.event ? event : frame.patch ? patch : link;
    assert.ok(matchesContract(contract, schema, frame));
    if (frame.event) assert.ok(rexEvent(frame.event));
  }
  for (const { label, message } of invalidPatches) assert.ok(!matchesContract(contract, patch, message), label);
  assert.ok(!matchesContract(contract, link, { version: 1, link: "up", engine: "incorrect_dialect" }));
  const malformedEvent = { event: "block.status", block: 42 };
  assert.ok(!matchesContract(contract, event, { version: 1, event: malformedEvent }));
  assert.ok(!rexEvent(malformedEvent));
  const update = { version: 1, id: 1, progress: { kind: "progress", text: "Preparing" } };
  assert.ok(matchesContract(contract, progress, update));
  assert.ok(!matchesContract(contract, progress, { ...update, progress: { ...update.progress, text: null } }));
});
