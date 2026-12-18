import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { operationFingerprint } from "../../engine/node/src/engine/operationJournal.ts";

const script = readFileSync(new URL("../../tests/fixtures/rune/code-block-run-relay.mjs", import.meta.url), "utf8");
const effort = "Run fixture";
const block = "block:source";
const requestId = "offline-run-1";
const op = "window.run";
const lookup = "window.run.lookup";

function peer(t, dir) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, dir], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stopped = once(child, "close");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const errors = [];
  child.stderr.on("data", data => errors.push(data));
  t.after(async () => {
    child.stdin.end();
    await stopped;
  });
  const next = async () => {
    const row = await lines.next();
    assert.equal(row.done, false, Buffer.concat(errors).toString("utf8"));
    return JSON.parse(row.value);
  };
  const send = (id, op, params) =>
    child.stdin.write(JSON.stringify({ version: 1, id, op, params }) + "\n");
  return { next, send, stopped };
}

test("the synthetic runner loses its Run reply and a new relay resolves it by exact input", {
  timeout: 5000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "eft393-run-proof-"));
  const journal = join(dir, "synthetic-run.json");
  try {
    const writer = peer(t, dir);
    assert.equal((await writer.next()).link, "up");
    writer.send(1, "ping");
    assert.ok((await writer.next()).result.protocol.operations.includes(lookup));
    writer.send(2, "transcript.slice", { effort, block, query: { limit: 100 } });
    const message = (await writer.next()).result.messages[0].text;
    const command = message.split("\n").slice(1, -1).join("\n");
    assert.equal(command, "fixture only 雪\nnext");
    assert.equal(existsSync(journal), false);
    const params = { effort, block, command, requestId, requireCwd: true };
    writer.send(3, op, params);
    assert.deepEqual(await writer.stopped, [0, null]);

    const original = readFileSync(journal, "utf8");
    const reader = peer(t, dir);
    assert.equal((await reader.next()).link, "up");
    const fingerprint = operationFingerprint(params);
    reader.send(1, lookup, { effort, requestId, fingerprint: operationFingerprint({ ...params, block: "block:other" }) });
    assert.equal((await reader.next()).result, null);
    reader.send(2, lookup, { effort, requestId, fingerprint });
    assert.deepEqual((await reader.next()).result, {
      operation: op, host: hostname(), effort, requestId, fingerprint,
      result: { status: "done", value: { session: "session:fixture", block: "block:opened", window: "window:fixture" } },
    });
    assert.equal(readFileSync(journal, "utf8"), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fixture refuses unrelated input and cannot create a receipt for it", {
  timeout: 5000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "eft393-run-proof-"));
  try {
    const writer = peer(t, dir);
    await writer.next();
    writer.send(1, op, { effort, block, requestId, requireCwd: true, command: "different fixture" });
    assert.deepEqual(await writer.stopped, [1, null]);
    assert.equal(existsSync(join(dir, "synthetic-run.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
