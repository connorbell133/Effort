import "./operation-coverage.test.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createFixtureBoardPeer } from "./board-patch-peer.mjs";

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
      case "$schema":
      case "$defs":
      case "title":
      case "description":
        return true;
      case "$ref": {
        const [file, pointer] = rule.split("#/");
        const document = file ? json(file) : root;
        const target = pointer.split("/").reduce((node, key) => node[key.replaceAll("~1", "/").replaceAll("~0", "~")], document);
        assert.ok(target, "Missing schema reference " + rule);
        return matches(target, value, document);
      }
      case "oneOf": return rule.filter(child => check(child, value)).length === 1;
      case "if": return true;
      case "then": return !schema.if || !check(schema.if, value) || check(rule, value);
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

const stream = json("board-stream-v1.fixtures.json");
const boardSchema = { $ref: manifest.board.result };
const legacyPatchSchema = { $ref: "reads-v1.schema.json#/$defs/patch" };

test("the wire envelope and existing patch anchor recognize all five Board patch variants", () => {
  const frames = [...fixtures.pushes, ...stream.events.map(step => step.message).filter(Boolean)];
  const kinds = new Set();
  for (const frame of frames) {
    assert.ok(matches(wire, frame), JSON.stringify(frame));
    if (!frame.patch) continue;
    assert.ok(matches(legacyPatchSchema, frame.patch), JSON.stringify(frame));
    const patch = frame.patch;
    kinds.add(["summary", "block", "prs", "home", "fields"].find(key => Object.hasOwn(patch, key)));
    if (patch.home) assert.deepEqual(patch.home.revision, patch.revision);
  }
  assert.deepEqual([...kinds].sort(), ["block", "fields", "home", "prs", "summary"]);
  for (const { label, message } of stream.invalidPatches) {
    assert.ok(!matches(wire, message), label);
    assert.ok(!matches(legacyPatchSchema, message.patch), label);
  }
  for (const frame of stream.linkAndRex) assert.ok(matches(wire, frame));
});

test("Board and block deltas reuse every snapshot field without making it required", () => {
  const snapshot = json("operations-v1.schema.json").$defs;
  const deltas = json("board-patch-v1.schema.json").$defs;
  for (const [shape, delta] of [["board", "boardFields"], ["boardBlock", "blockFields"]]) {
    const fields = Object.keys(snapshot[shape].properties);
    assert.deepEqual(deltas[delta].properties, Object.fromEntries(fields.map(name => [
      name, { $ref: `operations-v1.schema.json#/$defs/${shape}/properties/${name}` },
    ])));
    const schema = { $ref: "board-patch-v1.schema.json#/$defs/" + delta };
    assert.ok(matches(schema, {}));
    assert.ok(matches(schema, { futureField: { info: 12 } }));
  }
});

test("a public-contract client renders and reconciles Boards through gaps, stale patches and restart", () => {
  const peer = createFixtureBoardPeer();
  for (const snapshot of stream.snapshots) {
    assert.ok(matches(boardSchema, snapshot));
    assert.equal(peer.snapshot(snapshot.host, snapshot.name, snapshot), "apply");
  }
  for (const [index, step] of stream.events.entries()) {
    const { host, message, snapshot, reply, request, render, outcome, label = "step " + index } = step;
    const effort = step.effort ?? "Shared";
    if (reply) {
      assert.equal(rejection(request), null, label);
      assert.equal(request.op, "board", label);
      assert.equal(request.params.effort, effort, label);
      assert.ok(matches(result, reply), label);
      assert.equal(reply.id, request.id, label);
      assert.ok(matches(boardSchema, reply.result), label);
      assert.deepEqual(peer.read(host, effort), reply.result, label);
      assert.deepEqual(peer.render(host, effort), render, label);
      continue;
    }

    const unaffected = stream.snapshots
      .filter(scope => scope.host !== host || scope.name !== effort)
      .map(scope => [scope, peer.read(scope.host, scope.name)]);
    const previous = peer.read(host, effort);
    let decision;
    if (snapshot) {
      assert.ok(matches(boardSchema, snapshot), label);
      decision = peer.snapshot(host, effort, snapshot, step.fromLegacyReconnect);
      if (decision === "apply") assert.deepEqual(peer.read(host, effort), snapshot, label);
    } else {
      decision = peer.receive(host, effort, message);
    }
    assert.equal(decision, outcome, label);
    if (decision === "ignore" || decision === "refresh") assert.strictEqual(peer.read(host, effort), previous, label);
    for (const [scope, saved] of unaffected) assert.strictEqual(peer.read(scope.host, scope.name), saved, label);
    const updated = peer.read(host, effort);
    if (updated) assert.ok(matches(boardSchema, updated), label);
    else assert.equal(decision, "refresh", label);
    if (render) assert.deepEqual(peer.render(host, effort), render, label);
  }
  assert.equal(peer.readSummary("local", "Shared").live, false);
  assert.equal(peer.read("local", "Shared").session, "Legacy owner");
  assert.equal(peer.read("remote", "Shared").revision.sequence, 11);
  assert.equal(peer.read("legacy", "Shared").prs_at, null);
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
