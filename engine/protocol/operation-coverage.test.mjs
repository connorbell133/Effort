import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const wire = read("wire-v1.schema.json");
const legacy = read("wire-v1.fixtures.json").legacyOperations;
const compatibility = read("v1-compatibility-floor.json");
const manifest = read("operations-v1.json");
const advertised = wire.$defs.request.properties.op.enum;
const recoveryClasses = new Set(["read", "idempotent-write", "receipted-write", "external-effect-uncertain", "long-running"]);

function checkReference(ref, name) {
  assert.equal(typeof ref, "string", name + " must name a schema");
  const match = /^([a-z0-9-]+\.schema\.json)#\/\$defs\/([A-Za-z0-9_-]+)$/.exec(ref);
  assert.ok(match, name + " must refer to a local portable definition");
  assert.ok(Object.hasOwn(read(match[1]).$defs, match[2]), name + " points to an absent definition");
}

function checkCoverage(contracts, operations, legacyOperations) {
  assert.deepEqual(Object.keys(contracts).sort(), [...operations].sort(), "every advertised operation must have one contract");
  for (const [name, entry] of Object.entries(contracts)) {
    assert.equal(entry.advertise, name);
    assert.equal(entry.version, 1);
    assert.equal(entry.legacy, legacyOperations.includes(name), name + " changed its legacy capability policy");
    assert.equal(typeof entry.needsRex, "boolean", name + " must state Rex readiness");
    assert.ok(recoveryClasses.has(entry.recovery), name + " must state one valid recovery class");
    checkReference(entry.params, name + " params");
    checkReference(entry.result, name + " result");
    assert.match(entry.fixtures, /^[a-zA-Z0-9-]+\.fixtures\.json$/);
    const { accepted, rejected, invalidResults } = read(entry.fixtures);
    assert.ok(accepted.length > 0 && accepted.every(example => example.request.op === name),
      name + " must have a successful example");
    assert.ok(rejected.some(example => example.request.op === name && example.code === "invalid_request"),
      name + " must have a rejected parameter example");
    assert.ok(invalidResults.length > 0, name + " must have a rejected result example");
  }
}

test("the v1 manifest covers every advertised operation and preserves the deployed inventory", () => {
  checkCoverage(manifest, advertised, legacy);
  for (const name of compatibility.operations) assert.ok(advertised.includes(name), "v1 lost " + name);
  assert.deepEqual([...legacy].sort(), [...compatibility.legacyOperations].sort(), "legacy discovery changed");
});

test("the contract gate rejects missing operation coverage, dangling results and changed legacy capability", () => {
  const { board: _removed, ...missing } = manifest;
  assert.throws(() => checkCoverage(missing, advertised, legacy), /every advertised operation/);
  assert.throws(() => checkCoverage({ ...manifest, board: { ...manifest.board, result: "operations-v1.schema.json#/$defs/absent" } }, advertised, legacy), /absent definition/);
  assert.throws(() => checkCoverage({ ...manifest, board: { ...manifest.board, legacy: false } }, advertised, legacy), /legacy capability policy/);
});

test("the contract gate requires exactly one recognized recovery class", () => {
  const { recovery: _removed, ...board } = manifest.board;
  assert.throws(() => checkCoverage({ ...manifest, board }, advertised, legacy), /board must state one valid recovery class/);
  for (const recovery of ["safe-to-replay", ["read", "idempotent-write"]]) {
    assert.throws(() => checkCoverage({ ...manifest, board: { ...board, recovery } }, advertised, legacy),
      /board must state one valid recovery class/);
  }
});
