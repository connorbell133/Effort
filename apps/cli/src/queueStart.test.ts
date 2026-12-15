import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { createClient } from "@effort/client-ts";
import { socketTransport } from "@effort/client-ts/node";
import { boardFixture, queueFixture } from "./fixtures/board.ts";
import { manualQueueStartName, runManualQueueStart } from "./queueStart.ts";
import type { Output } from "./shell/run.ts";

const manual = { op: "start", name: "next" };

test("only named manual starts can use the queue-start adapter", () => {
  assert.equal(manualQueueStartName(manual, {}), "next");
  assert.equal(manualQueueStartName(manual, { REX_EFFORT_QUEUE_CLAIM: "owned-claim" }), undefined);
  assert.equal(manualQueueStartName(manual, { REX_EFFORT_DIRECT_ENGINE: "1" }), undefined);
  assert.equal(manualQueueStartName({ op: "start" }, {}), undefined);
  assert.equal(manualQueueStartName({ op: "cancel", name: "next" }, {}), undefined);
});

test("manual queue start binds the observed entry and never retries after dispatch", { timeout: 5000 }, async t => {
  const root = mkdtempSync("/tmp/effort-queue-cli-");
  const path = join(root, "fixture.sock");
  const peers = new Set<Socket>();
  const calls: { op: string; params: Record<string, unknown> }[] = [];
  const queueEntry = { name: "Next", identity: "original-entry", after: "block:before" };
  let observed: Pick<typeof queueEntry, "name" | "after"> & { identity?: string } = queueEntry;
  let current = queueEntry;
  let applied = 0;
  let dropReply = false;
  const server = createServer(socket => {
    peers.add(socket);
    socket.once("close", () => peers.delete(socket));
    const write = (value: object) => socket.write(JSON.stringify(value) + "\n");
    write({ link: "up", engine: "typescript", version: 1 });
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      const reply = (result: unknown) => write({ id, version: 1, result });
      if (op === "ping") return write({ id, result: { runtime: "typescript", protocol: { version: 1, operations: ["board", "queue.start"] } } });
      calls.push({ op, params });
      if (op === "board") return reply({ ...boardFixture("Fixture"), queue: [queueFixture(observed)] });
      if (op !== "queue.start") return write({ id, version: 1, code: "unsupported_operation", error: "unexpected operation" });
      if (params.expectedQueueId !== current.identity || params.expectedAfter !== current.after)
        return write({ id, version: 1, code: "operation_failed", error: "Next changed. Check the queue and try again." });
      applied++;
      if (dropReply) return socket.destroy();
      reply("started Next in block:next");
    });
  });
  server.listen(path);
  await once(server, "listening");
  const ready = Promise.withResolvers<void>();
  const client = createClient({ connect: socketTransport(path), onState: up => { if (up) ready.resolve(); } });
  t.after(async () => {
    client.stop();
    for (const peer of peers) peer.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });
  client.start();
  await ready.promise;
  const output: Output[] = [];
  const shell = { write: (value: Output) => { output.push(value); } };
  const run = (env: NodeJS.ProcessEnv = { REX_BLOCK: "block:orchestrator" }) => runManualQueueStart(shell, manual, client, "Fixture", new AbortController().signal, env);

  await assert.rejects(run({ REX_BLOCK: "block:orchestrator", REX_EFFORT_QUEUE_CLAIM: "owned" }), /manual queue start/);
  assert.deepEqual(calls, []);
  await run();
  const selection = { effort: "Fixture", name: "next", callerBlock: "block:orchestrator", by: "block:orchestrator",
    expectedQueueId: "original-entry", expectedAfter: "block:before" };
  assert.deepEqual(calls.splice(0), [{ op: "board", params: { effort: "Fixture" } }, { op: "queue.start", params: selection }]);
  assert.deepEqual(output.splice(0), [{ kind: "text", text: "started Next in block:next" }]);

  observed = { name: "Next", after: "block:before" };
  await assert.rejects(run(), /no confirmed identity/);
  assert.deepEqual(calls.splice(0), [{ op: "board", params: { effort: "Fixture" } }]);
  observed = queueEntry;
  current = { ...queueEntry, identity: "replacement-entry" };
  await assert.rejects(run(), /Next changed/);
  current = { ...queueEntry, after: "block:replacement" };
  await assert.rejects(run(), /Next changed/);
  assert.deepEqual(calls.splice(0).filter(({ op }) => op === "queue.start").map(({ params }) => params), [selection, selection]);
  assert.equal(applied, 1);
  assert.deepEqual(output, []);

  current = queueEntry;
  dropReply = true;
  await assert.rejects(run(), /Check the queue and Rex before retrying/);
  assert.deepEqual(calls, [{ op: "board", params: { effort: "Fixture" } }, { op: "queue.start", params: selection }]);
  assert.equal(applied, 2);
  assert.deepEqual(output, []);
});
