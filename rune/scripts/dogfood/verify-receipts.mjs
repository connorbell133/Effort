// Inspect archived private dogfood receipts without starting Rex, an engine or either client.
// node verify-receipts.mjs terminal|final|sustained /absolute/path/to/receipts
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [mode, dir] = process.argv.slice(2);
assert.ok(["terminal", "final", "sustained"].includes(mode) && dir,
  "usage: verify-receipts.mjs terminal|final|sustained RECEIPTS_DIR");
const read = name => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
const text = entries => entries.map(line => line.replace(/^\S+ /, ""));
const identity = receipt => ({
  host: receipt.host,
  machine: receipt.machine,
  effort: receipt.effort,
  rexSession: receipt.rexSession,
  workers: receipt.workers.map(({ id, name, role, checkout }) => ({ id, name, role, checkout })),
  checkouts: receipt.checkouts.map(({ path, branch, writer, blocks }) => ({ path, branch, writer, blocks })),
});
const hasInbox = (receipt, kind, block) => receipt.inbox.some(item => item.kind === kind && item.block === block);
const first = read(mode === "sustained" ? "cp1-before" : "0-before");
const a = first.workers.find(worker => worker.name === "Worker A").id;
assert.equal(first.host, "local");
assert.equal(first.workers.length, 3);
assert.equal(first.checkouts.length, 4);
assert.equal(new Set(first.workers.map(worker => worker.id)).size, 3);
assert.ok(hasInbox(first, "ask", a));
assert.deepEqual(first.answersReceivedByA, []);
assert.deepEqual(first.linesTypedIntoB, []);

if (mode === "sustained") {
  let previous = first;
  for (const checkpoint of [1, 2, 3, 4]) {
    const before = read(`cp${checkpoint}-before`);
    const after = read(`cp${checkpoint}-after`);
    const restarted = checkpoint === 1 || checkpoint === 3;
    for (const receipt of [before, after]) {
      assert.deepEqual(identity(receipt), identity(first));
      assert.ok(hasInbox(receipt, "ask", a));
      assert.deepEqual(receipt.answersReceivedByA, []);
    }
    assert.equal(before.ownerPid, previous.ownerPid);
    assert.deepEqual(before.linesTypedIntoB, previous.linesTypedIntoB);
    assert.equal(after.ownerPid !== before.ownerPid, restarted);
    assert.deepEqual(text(after.linesTypedIntoB), [
      ...text(before.linesTypedIntoB), `checkpoint ${checkpoint} line through Rune's Terminal`,
    ]);
    previous = after;
  }
  console.log("Sustained receipts: four checkpoints, two owner restarts, four distinct B inputs, A still awaiting answer.");
} else {
  const restart = read("2-after-restart");
  const relaunched = read("3-after-rune");
  const rollback = read("4-after-rollback");
  for (const receipt of [restart, relaunched, rollback]) assert.deepEqual(identity(receipt), identity(first));
  assert.notEqual(restart.ownerPid, first.ownerPid);
  assert.equal(relaunched.ownerPid, restart.ownerPid);
  assert.equal(rollback.ownerPid, restart.ownerPid);
  assert.equal(restart.runeDraftAfterRestart, true);
  assert.equal(relaunched.runeDraftAfterRelaunch, false);
  assert.ok(hasInbox(relaunched, "ask", a));
  const expected = ["typed into B through Rune's Terminal"];
  if (mode === "final") {
    expected.push("sent to B through Rune's composer");
    const send = read("3a-rune-send");
    assert.deepEqual(identity(send), identity(first));
    assert.deepEqual(text(send.linesTypedIntoB), expected);
    assert.deepEqual(send.answersReceivedByA, []);
    assert.ok(hasInbox(send, "ask", a));
    const b = first.workers.find(worker => worker.name === "Worker B").id;
    const part = value => value.replace(/%/g, "%25").replace(/:/g, "%3A").replace(/\//g, "%2F");
    const target = worker => `${first.host}:${part(first.effort)}:${part(worker)}`;
    const actionIds = [`worker:${target(a)}`, `worker:${target(b)}`, `composer:${target(b)}`, `send:${target(b)}`];
    const independent = join(dir, "..", "ax-root-b-send-ready.json");
    const native = JSON.parse(readFileSync(existsSync(independent) ? independent : join(dir, "..", "ax-b-send-ready.json"), "utf8"));
    assert.deepEqual(native.missing, []);
    assert.deepEqual(native.duplicate, []);
    assert.deepEqual(native.controls.map(control => control.identifier).sort(), [...actionIds].sort());
    const controls = new Map(native.controls.map(control => [control.identifier, control]));
    for (const id of actionIds) {
      const control = controls.get(id);
      assert.ok(control.role && control.help.includes(first.effort) && control.help.includes(`host ${first.host}`));
      assert.ok(control.actions?.includes("AXPress"));
    }
    assert.ok(controls.get(actionIds[0]).help.includes(a));
    assert.ok(controls.get(actionIds[1]).help.includes(b));
    assert.equal(controls.get(actionIds[2]).role, "AXTextArea");
    assert.equal(controls.get(actionIds[2]).title, "Message Worker B");
    assert.equal(controls.get(actionIds[3]).role, "AXButton");
    assert.equal(controls.get(actionIds[3]).title, "Send");
    assert.ok(controls.get(actionIds[3]).help.includes("Worker B"));
    assert.ok(controls.get(actionIds[3]).help.includes("never sent again"));
    const audits = JSON.parse(readFileSync(join(dir, "..", "rune-controls.json"), "utf8"));
    for (const step of ["a-question", "b-draft", "b-terminal", "c-failed"]) {
      const entries = audits[step];
      assert.ok(entries?.length, `${step}: missing actionable controls`);
      assert.equal(new Set(entries.map(entry => entry.key)).size, entries.length, `${step}: duplicate keys`);
      assert.ok(entries.every(entry => entry.key && entry.role && entry.name && entry.description && entry.actions?.length),
        `${step}: incomplete actionable control metadata`);
    }
  }
  assert.deepEqual(text(rollback.linesTypedIntoB), expected);
  assert.deepEqual(text(rollback.answersReceivedByA), ["main"]);
  assert.ok(hasInbox(rollback, "done", a));
  assert.ok(!hasInbox(rollback, "ask", a));
  console.log(`${mode} receipts: same host, session, workers, checkout writers; owner restarted; exact input and rollback verified.`);
}
