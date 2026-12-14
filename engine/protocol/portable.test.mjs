import "./operation-coverage.test.mjs";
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
      case "pattern": return typeof value !== "string" || new RegExp(rule, "u").test(value);
      // Supplementary code points require two code units. Honor the deployed host's limit.
      case "x-effort-maxUtf16CodeUnits": return typeof value !== "string" || value.length <= rule;
      case "minLength": return typeof value !== "string" || [...value].length >= rule;
      case "minItems": return !Array.isArray(value) || value.length >= rule;
      case "maxItems": return !Array.isArray(value) || value.length <= rule;
      case "x-effort-uniqueBy": return !Array.isArray(value)
        || new Set(value.map(item => item?.[rule])).size === value.length;
      case "items": return !Array.isArray(value) || value.every(item => check(rule, item));
      case "minProperties": return !object || Object.keys(value).length >= rule;
      case "required": return !object || rule.every(key => Object.hasOwn(value, key));
      case "properties": return !object || Object.entries(rule).every(([key, child]) =>
        !Object.hasOwn(value, key) || check(child, value[key]));
      case "additionalProperties": return !object || Object.entries(value).every(([key, item]) =>
        Object.hasOwn(properties, key) || (typeof rule === "boolean" ? rule : check(rule, item)));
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
  assert.deepEqual(Object.keys(manifest).sort(), [...request.properties.op.enum].sort());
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
    assert.ok(request.properties.op.enum.includes(contract.advertise), "operation missing from v1 inventory");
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
      if (op === "burst.create") {
        assert.equal(reply.result.effort, request.params.effort);
        assert.equal(reply.result.requestId, request.params.requestId);
      }
      if (op === "operation.lookup" && reply.result !== null) {
        assert.equal(reply.result.result.effort, request.params.effort);
        assert.equal(reply.result.result.requestId, request.params.requestId);
      }
    }
    for (const { request, code } of rejected) assert.equal(rejection(request), code);
    for (const value of invalidResults) assert.ok(!matches(resultSchema, value));
  });
}

test("Board stream examples preserve other hosts during gaps and restart", () => {
  const stream = json("board-stream-v1.fixtures.json");
  const boardSchema = { $ref: manifest.board.result };
  const patchSchema = { $ref: "reads-v1.schema.json#/$defs/patch" };
  const latest = new Map();
  for (const snapshot of stream.snapshots) {
    assert.ok(matches(boardSchema, snapshot));
    if (snapshot.revision) latest.set(snapshot.host, snapshot.revision);
  }
  const retired = new Map();
  for (const { host, message, snapshot, outcome } of stream.events) {
    const previous = latest.get(host);
    const epochs = retired.get(host) ?? new Set();
    if (snapshot) {
      assert.ok(matches(boardSchema, snapshot));
      assert.equal(snapshot.host, host);
      const revision = snapshot.revision;
      assert.ok(revision && !epochs.has(revision.epoch));
      assert.ok(!previous || previous.epoch !== revision.epoch || revision.sequence > previous.sequence);
      if (previous && previous.epoch !== revision.epoch) epochs.add(previous.epoch);
      retired.set(host, epochs);
      latest.set(host, revision);
      assert.equal(outcome, "apply");
      continue;
    }
    assert.ok(matches(wire.$defs.patch, message));
    assert.ok(matches(patchSchema, message.patch));
    const { revision, home } = message.patch;
    if (revision) assert.equal(revision.host, host);
    if (home) assert.deepEqual(home.revision, revision);
    const decision = !revision ? previous ? "refresh" : "legacy"
      : revision.host !== host || epochs.has(revision.epoch) ? "ignore"
      : previous?.epoch !== revision.epoch ? "refresh"
      : revision.sequence <= previous.sequence ? "ignore"
      : revision.sequence === previous.sequence + 1 ? "apply" : "refresh";
    assert.equal(decision, outcome);
    if (decision === "apply") latest.set(host, revision);
  }
  assert.deepEqual([...latest.values()].map(({ host, epoch, sequence }) => [host, epoch, sequence]), [
    ["local", "d", 2],
    ["remote", "b", 9],
  ]);
  for (const frame of stream.linkAndRex) {
    assert.ok(matches(frame.event ? wire.$defs.event : link, frame));
  }
});

test("checkout identity, limited callers and uncertain dispatch", () => {
  const { accepted } = json(manifest["checkout.action"].fixtures);
  const action = accepted[0].request;
  const cases = json("delivery-outcomes-v1.fixtures.json");
  assert.equal(manifest["checkout.action"].localOnly, false);
  assert.equal(manifest["checkout.run"].localOnly, true);
  assert.equal(manifest["proof.post"].localOnly, true);
  assert.notDeepEqual(action.params.expected, cases.identityMismatch.observed);
  assert.equal(cases.identityMismatch.reply.id, action.id);
  assert.ok(matches(wire.$defs.rejection, cases.identityMismatch.reply));
  assert.equal(cases.identityMismatch.reply.code, "operation_failed");
  for (const { phase, writes, replay, outcome } of cases.interruptions) {
    assert.equal(writes, phase === "before_dispatch" ? 0 : 1);
    assert.equal(replay, false);
    assert.equal(outcome, phase === "before_dispatch" ? "cancelled" : "uncertain");
  }
});

test("delivery constraints reject out-of-range claims, paths and ambiguous selections", () => {
  const example = op => json(manifest[op].fixtures).accepted[0].request;
  const invalid = (op, changes) => {
    const req = example(op);
    assert.equal(rejection({ ...req, params: { ...req.params, ...changes } }), "invalid_request");
  };
  invalid("checkout.hold", { items: Array(1025).fill("src") });
  invalid("checkout.writer", { path: "/" + "a".repeat(8192) });
  invalid("checkout.touched", { files: ["/work/demo/\u0000"] });
  invalid("upkeep.preview", { block: "" });
  invalid("upkeep.apply", { skip: Array(2001).fill("skip") });
  invalid("upkeep.apply", { actor: "😀".repeat(65) });
});

test("observer fixtures describe only read operations and never expose screen data through block inventory", () => {
  const schema = json("observer-v1.schema.json");
  const { accepted, rejected, pushes, invalidResults } = json("observer-v1.fixtures.json");
  assert.deepEqual(accepted.map(({ request }) => request.op), ["ping", "sessions", "blocks", "screen"]);
  for (const { request, reply } of accepted) {
    assert.ok(matches(schema.$defs.request, request, schema));
    assert.ok(matches(schema.$defs.reply, reply, schema));
    assert.ok(matches(schema.$defs[request.op], reply.result, schema));
    assert.equal(reply.id, request.id);
  }
  for (const { request, reply } of rejected) {
    assert.ok(!matches(schema.$defs.request, request, schema));
    assert.ok(matches(schema.$defs.error, reply, schema));
  }
  for (const push of pushes) assert.ok(matches("event" in push ? schema.$defs.event : schema.$defs.link, push, schema));
  for (const { op, result } of invalidResults) assert.ok(!matches(schema.$defs[op], result, schema));
});
