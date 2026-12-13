import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const json = name => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const wire = json("wire-v1.schema.json");
const fixtures = json("wire-v1.fixtures.json");
const manifest = json("operations-v1.json");

// Deliberately small subset for these examples. Reject unknown keywords rather than
// silently passing a new constraint. Other runtimes can use a Draft 2020-12 validator.
function matches(schema, value, root = wire) {
  const check = (child, item) => matches(child, item, root);
  const properties = schema.properties ?? {};
  const object = value !== null && typeof value === "object" && !Array.isArray(value);
  return Object.entries(schema).every(([keyword, rule]) => {
    switch (keyword) {
      case "$ref": {
        const [file, pointer] = rule.split("#/$defs/");
        const document = file ? json(file) : root;
        return matches(document.$defs[pointer], value, document);
      }
      case "oneOf": return rule.filter(child => check(child, value)).length === 1;
      case "const": return value === rule;
      case "enum": return rule.includes(value);
      case "type": return [rule].flat().some(type => {
        if (type === "integer") return Number.isInteger(value);
        const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
        return type === actual;
      });
      case "minimum": return value >= rule;
      case "maximum": return value <= rule;
      case "pattern": return new RegExp(rule, "u").test(value);
      case "items": return !Array.isArray(value) || value.every(item => check(rule, item));
      case "required": return !object || rule.every(key => Object.hasOwn(value, key));
      case "properties": return !object || Object.entries(rule).every(([key, child]) =>
        !Object.hasOwn(value, key) || check(child, value[key]));
      case "additionalProperties": return !object || rule || Object.keys(value).every(key => Object.hasOwn(properties, key));
      default: throw Error("Unsupported schema keyword " + keyword);
    }
  });
}

const { request, version, result, discoveryRequest, discoveryResult, link } = wire.$defs;
function rejection(message) {
  if (!matches(version, message.version)) return "unsupported_version";
  // Check shape before operation membership, even for an unknown operation name.
  const shape = { ...request, properties: { ...request.properties, op: { type: "string" } } };
  if (!matches(shape, message)) return "invalid_request";
  if (!matches(request.properties.op, message.op)) return "unsupported_operation";
  assert.ok(Object.hasOwn(manifest, message.op), "Missing operation contract for " + message.op);
  return matches({ $ref: manifest[message.op].params }, message.params) ? null : "invalid_request";
}

test("v1 discovery and legacy capability rules", () => {
  assert.ok(Object.hasOwn(manifest, "board") && Object.hasOwn(manifest, "operation.lookup"));
  const [ping, current, legacy] = fixtures.discovery;
  assert.ok(matches(link, fixtures.pushes.find(push => push.link)));
  assert.ok(matches(discoveryRequest, ping));
  for (const reply of [current, legacy]) {
    assert.ok(matches(discoveryResult, reply));
    assert.equal(reply.id, ping.id);
  }
  assert.ok(!Object.hasOwn(legacy.result, "protocol"));
  assert.ok(!matches(discoveryResult, { id: ping.id, result: { ...current.result, protocol: { version: 2, operations: [] } } }));
  for (const [op, contract] of Object.entries(manifest)) {
    assert.equal(contract.version, current.result.protocol.version);
    assert.equal(contract.advertise, op);
    assert.ok(current.result.protocol.operations.includes(contract.advertise));
    assert.equal(contract.legacy, fixtures.legacyOperations.includes(op));
  }
});

for (const [op, contract] of Object.entries(manifest)) {
  test(op + " portable request and result examples", () => {
    const { accepted, rejected, invalidResults } = json(contract.fixtures);
    const resultSchema = { $ref: contract.result };
    assert.ok(accepted.length && rejected.length && invalidResults.length);
    for (const { request, reply } of accepted) {
      assert.equal(request.op, op);
      assert.equal(rejection(request), null);
      assert.ok(matches(result, reply));
      assert.equal(reply.id, request.id);
      assert.ok(matches(resultSchema, reply.result));
      if (op === "operation.lookup" && reply.result !== null) {
        assert.equal(reply.result.result.effort, request.params.effort);
        assert.equal(reply.result.result.requestId, request.params.requestId);
      }
    }
    for (const { request, code } of rejected) assert.equal(rejection(request), code);
    for (const value of invalidResults) assert.ok(!matches(resultSchema, value));
  });
}
