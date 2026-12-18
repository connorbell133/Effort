import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { nativeFixture } from "./native-connection-editor.mjs";

async function fixture(t, options) {
  const root = await mkdtemp(join(tmpdir(), "rune-atomic-connections-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const answer = await nativeFixture(root, options);
  let id = 0;
  const call = (op, params) => answer({ version: 1, id: ++id, op: "hosts.connections." + op, params });
  const result = async (op, params) => (await call(op, params))[0].result;
  const { ownerId } = await result("read", {});
  const edit = (name, expectedRevision, action) => ({ ownerId, requestId: randomUUID(), name, expectedRevision, action });
  return { edit, call, result };
}

test("fixture recovers the exact credential-change receipt without replay", async t => {
  const { edit, call, result } = await fixture(t, { loseFirst: true, unknownFirst: true });
  const secret = "fixture-" + randomUUID();
  const mutation = edit("studio", 1, {
    kind: "edit", url: "http://127.0.0.1:4101", credential: { kind: "change", value: secret },
  });
  const { ownerId, requestId } = mutation;
  assert.deepEqual(await result("edit", mutation), { status: "ambiguous" });
  assert.deepEqual(await result("lookup", { ownerId, requestId }), { status: "unknown" });
  const known = await result("lookup", { ownerId, requestId });
  assert.deepEqual(known, {
    status: "known", receipt: { version: 1, ownerId, requestId, name: "studio", outcome: "committed", revision: 2 },
  });
  assert.deepEqual(await result("edit", mutation), { status: "request_id_reused" });
  const frames = await call("read", {});
  assert.deepEqual(frames[0].result.rows, [{ name: "studio", revision: 2, url: "http://127.0.0.1:4101", passwordPresent: true }]);
  assert.ok(!JSON.stringify([known, frames]).includes(secret));
  assert.deepEqual(await result("lookup", { ownerId: randomUUID(), requestId }), { status: "wrong_owner" });
});

test("fixture exposes the current revision on conflict, then forgets and removes only the named peer", async t => {
  const { edit, call, result } = await fixture(t, { conflictFirst: true });
  const addition = await call("edit", edit("spare", 0, {
    kind: "add", url: "http://127.0.0.1:4102", credential: { kind: "keep" },
  }));
  assert.deepEqual(addition[1], { version: 1, event: { event: "effort.config_changed" } });
  const stale = await result("edit", edit("studio", 1, {
    kind: "edit", url: "http://127.0.0.1:4101", credential: { kind: "forget" },
  }));
  assert.equal(stale.receipt.outcome, "conflict");
  assert.equal(stale.receipt.revision, 2);
  assert.equal((await result("edit", edit("studio", 2, {
    kind: "edit", url: "http://127.0.0.1:4101", credential: { kind: "forget" },
  }))).receipt.outcome, "committed");
  await result("edit", edit("studio", 3, { kind: "remove" }));
  assert.deepEqual((await result("read", {})).rows, [
    { name: "studio", revision: 4, url: null, passwordPresent: false },
    { name: "spare", revision: 1, url: "http://127.0.0.1:4102", passwordPresent: false },
  ]);
});


test("the native stdio entry advertises the approved owner contract and exits on detach", { timeout: 5000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "rune-atomic-connections-"));
  const file = fileURLToPath(new URL("./native-connection-editor.mjs", import.meta.url));
  const child = spawn(process.execPath, [file, root], { stdio: ["pipe", "pipe", "pipe"] });
  const exit = once(child, "close");
  t.after(async () => {
    child.kill();
    await exit;
    await rm(root, { recursive: true, force: true });
  });
  const frames = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await frames.next()).value);
  assert.deepEqual(await next(), { version: 1, link: "down", engine: "typescript" });
  const send = frame => child.stdin.write(JSON.stringify(frame) + "\n");
  send({ id: 1, op: "ping" });
  assert.deepEqual((await next()).result.protocol.operations,
    ["hosts.connections.read", "hosts.connections.edit", "hosts.connections.lookup"]);
  send({ id: 2, version: 1, op: "hosts.connections.read", params: {} });
  assert.deepEqual((await next()).result.rows, [{
    name: "studio", revision: 1, url: "http://127.0.0.1:4100", passwordPresent: true,
  }]);
  child.stdin.end();
  assert.deepEqual(await exit, [0, null]);
});
