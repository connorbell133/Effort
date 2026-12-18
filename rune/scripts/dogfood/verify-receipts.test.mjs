import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const verifier = fileURLToPath(new URL("verify-receipts.mjs", import.meta.url));
const terminal = "stamp typed into B through Rune's Terminal";
const send = "stamp sent to B through Rune's composer";
const ids = ["worker:local:Proof:block%3Aa", "worker:local:Proof:block%3Ab",
  "composer:local:Proof:block%3Ab", "send:local:Proof:block%3Ab"];

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "dogfood-receipts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const receipts = join(dir, "receipts");
  mkdirSync(receipts);
  const first = {
    host: "local", machine: "private-fixture", effort: "Proof", rexSession: "session:proof", ownerPid: "one",
    workers: ["a", "b", "c"].map(id => ({ id: `block:${id}`, name: `Worker ${id.toUpperCase()}`, role: "agent" })),
    checkouts: ["main", "a", "b", "c"].map(branch => ({ path: `/fixture/${branch}`, branch, writer: branch })),
    inbox: [{ kind: "ask", block: "block:a" }], answersReceivedByA: [], linesTypedIntoB: [],
  };
  const save = (name, update = {}) => writeFileSync(join(receipts, `${name}.json`), JSON.stringify({ ...first, ...update }));
  save("0-before");
  const restarted = { ownerPid: "two", runeDraftAfterRestart: true, linesTypedIntoB: [terminal] };
  save("2-after-restart", restarted);
  const delivered = { ...restarted, linesTypedIntoB: [terminal, send] };
  save("3a-rune-send", delivered);
  save("3-after-rune", { ...delivered, runeDraftAfterRelaunch: false });
  save("4-after-rollback", { ...delivered, answersReceivedByA: ["stamp main"], inbox: [{ kind: "done", block: "block:a" }] });
  const native = { missing: [], duplicate: [], controls: [
    { identifier: ids[0], role: "AXStaticText", help: "Open Worker A block:a in Proof on host local", actions: ["AXPress"] },
    { identifier: ids[1], role: "AXStaticText", help: "Open Worker B block:b in Proof on host local", actions: ["AXPress"] },
    { identifier: ids[2], role: "AXTextArea", title: "Message Worker B", help: "Draft to Worker B in Proof on host local", actions: ["AXPress"] },
    { identifier: ids[3], role: "AXButton", title: "Send", help: "Send to Worker B in Proof on host local; never sent again without action", actions: ["AXPress"] },
  ] };
  const audits = Object.fromEntries(["a-question", "b-draft", "b-terminal", "c-failed"].map(step => [step, [
    { key: ids[0], role: "button", name: "Worker A", description: "Open Worker A in Proof on host local", actions: ["click"] },
  ]]));
  writeFileSync(join(dir, "rune-controls.json"), JSON.stringify(audits));
  const saveNative = value => writeFileSync(join(dir, "ax-root-b-send-ready.json"), JSON.stringify(value));
  const verify = () => spawnSync(process.execPath, [verifier, "final", receipts], { encoding: "utf8" });
  return { native, saveNative, verify };
}

test("final receipt requires the exact native controls and descriptions", t => {
  const { native, saveNative, verify } = fixture(t);
  saveNative(native);
  assert.equal(verify().status, 0);
  native.controls[3].help = "Send to Worker A in Proof on host local";
  saveNative(native);
  assert.notEqual(verify().status, 0);
});

test("missing or duplicated native controls cannot pass the final receipt", t => {
  const { native, saveNative, verify } = fixture(t);
  assert.notEqual(verify().status, 0);
  native.duplicate.push(ids[3]);
  saveNative(native);
  assert.notEqual(verify().status, 0);
});
