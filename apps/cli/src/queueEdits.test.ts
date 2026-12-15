import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { promisify } from "node:util";
import { boardFixture, queueFixture } from "./fixtures/board.ts";
import { manualQueueEdit } from "./queueEdits.ts";

test("only representable named queue edits use v1", () => {
  assert.deepEqual(manualQueueEdit({ op: "cancel", name: "Next", json: true }, {}), { op: "queue.cancel", name: "Next" });
  assert.deepEqual(manualQueueEdit({ op: "move", name: "Next", position: 2 }, {}),
    { op: "queue.move", name: "Next", position: 2, json: false });
  assert.equal(manualQueueEdit({ op: "move", name: "Next", position: 0 }, {}), undefined);
  assert.equal(manualQueueEdit({ op: "move", name: "Next", position: Number.MAX_SAFE_INTEGER + 1 }, {}), undefined);
  assert.equal(manualQueueEdit({ op: "defer", name: "Next" }, {}), undefined);
  assert.equal(manualQueueEdit({ op: "cancel", name: " " }, {}), undefined);
  assert.equal(manualQueueEdit({ op: "cancel", name: "Next" }, { REX_EFFORT_QUEUE_CLAIM: "owned" }), undefined);
  assert.equal(manualQueueEdit({ op: "cancel", name: "Next" }, { REX_EFFORT_DIRECT_ENGINE: "1" }), undefined);
});

test("public queue edits preserve identity, output and lost-reply handling", { timeout: 12_000 }, async t => {
  const home = mkdtempSync("/tmp/effort-cli-queue-edits-");
  const peers = new Set<Socket>();
  const calls: { op: string; params: Record<string, unknown> }[] = [];
  const entry = { name: "Next", identity: "original-entry", after: "block:prior" };
  const selection = { effort: "Fixture", name: "next", by: "operator", expectedQueueId: entry.identity, expectedAfter: entry.after };
  const moveReply = '[{"position":2,"name":"Next"}]';
  const moveText = " 2 Next                   queued    after Prior                  -";
  let current = entry;
  let observed: Pick<typeof entry, "name" | "after"> & { identity?: string } = entry;
  let link = "up";
  let supported = true;
  let wrongReply: string | undefined;
  let dropReply = false;
  let applied = 0;
  const server = createServer(peer => {
    peers.add(peer);
    peer.once("close", () => peers.delete(peer));
    const send = (message: object) => peer.write(JSON.stringify(message) + "\n");
    send({ version: 1, engine: "typescript", link });
    createInterface({ input: peer }).on("line", line => {
      const { op, params, id } = JSON.parse(line);
      const reply = (result: unknown) => send({ id, version: 1, result });
      if (op === "ping") return send({ id, result: { runtime: "typescript", protocol: { version: 1,
        operations: ["board", "caller.resolve", ...(supported ? ["queue.cancel", "queue.move"] : [])] } } });
      calls.push({ op, params });
      if (op === "caller.resolve") return reply({ effort: "Fixture" });
      if (op === "board") return reply({ ...boardFixture("Fixture"), queue: [queueFixture(observed)] });
      if (params.expectedQueueId !== current.identity || params.expectedAfter !== current.after)
        return send({ id, version: 1, code: "operation_failed", error: "The selected queue entry changed." });
      applied++;
      if (dropReply) return peer.destroy();
      return reply(wrongReply ?? (op === "queue.cancel" ? "cancelled Next" : params.json ? moveReply : moveText));
    });
  });
  server.listen(join(home, "serve.sock"));
  t.after(async () => {
    for (const peer of peers) peer.destroy();
    if (server.listening) await new Promise<void>(done => server.close(() => done()));
    rmSync(home, { recursive: true, force: true });
  });
  await once(server, "listening");

  const dispatch = JSON.stringify(new URL("./dispatch.ts", import.meta.url).href);
  const source = `import { runCli } from ${dispatch}; await runCli(process.argv.slice(1));`;
  const env = { HOME: home, REX_EFFORT_HOME: home, REX_EFFORT_STATE: home, PATH: "/usr/bin:/bin", REX_EFFORT_BY: "operator" };
  const invoke = (extras: NodeJS.ProcessEnv, ...args: string[]) => promisify(execFile)(process.execPath,
    ["--input-type=module", "-e", source, "--", "-e", "Fixture", "queue", ...args], { env: { ...env, ...extras }, cwd: home, timeout: 4000 });
  const run = (...args: string[]) => invoke({}, ...args);
  const failed = (pattern: RegExp) => (error: Error & { code: number; stdout: string; stderr: string }) => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    assert.match(error.stderr, pattern);
    return true;
  };

  assert.equal((await run("cancel", "next", "--json")).stdout, "cancelled Next\n");
  assert.deepEqual(calls.splice(0), [
    { op: "caller.resolve", params: { effort: "Fixture" } }, { op: "board", params: { effort: "Fixture" } },
    { op: "queue.cancel", params: selection },
  ]);
  assert.equal((await run("move", "next", "2", "--json")).stdout, moveReply + "\n");
  assert.deepEqual(calls.splice(0).at(-1), { op: "queue.move", params: { ...selection, position: 2, json: true } });
  assert.equal((await run("move", "next", "2")).stdout, moveText + "\n");
  assert.deepEqual(calls.splice(0).at(-1), { op: "queue.move", params: { ...selection, position: 2, json: false } });

  current = { ...entry, identity: "replacement" };
  await assert.rejects(run("cancel", "next"), failed(/selected queue entry changed/));
  assert.deepEqual(calls.splice(0).at(-1), { op: "queue.cancel", params: selection });
  current = { ...entry, after: "block:replacement" };
  await assert.rejects(run("move", "next", "2"), failed(/selected queue entry changed/));
  assert.deepEqual(calls.splice(0).at(-1), { op: "queue.move", params: { ...selection, position: 2, json: false } });
  assert.equal(applied, 3);
  current = entry;

  observed = { name: entry.name, after: entry.after };
  await assert.rejects(run("cancel", "next"), failed(/no confirmed identity/));
  assert.deepEqual(calls.splice(0).map(({ op }) => op), ["caller.resolve", "board"]);
  observed = entry;
  supported = false;
  await assert.rejects(run("cancel", "next"), failed(/Unsupported engine operation/));
  assert.deepEqual(calls.splice(0).map(({ op }) => op), ["caller.resolve", "board"]);
  supported = true;

  wrongReply = "cancelled Different";
  await assert.rejects(run("cancel", "next"), failed(/did not confirm the queue change/));
  assert.deepEqual(calls.splice(0).map(({ op }) => op), ["caller.resolve", "board", "queue.cancel"]);
  wrongReply = "[null]";
  await assert.rejects(run("move", "next", "2", "--json"), failed(/did not confirm the queue change/));
  assert.deepEqual(calls.splice(0).map(({ op }) => op), ["caller.resolve", "board", "queue.move"]);
  wrongReply = undefined;
  dropReply = true;
  await assert.rejects(run("cancel", "next"), failed(/did not confirm the queue change/));
  assert.deepEqual(calls.splice(0).map(({ op }) => op), ["caller.resolve", "board", "queue.cancel"]);
  assert.equal(applied, 6);

  await assert.rejects(invoke({ REX_BLOCK: "block:elsewhere" }, "cancel", "next"), failed(/does not belong/));
  assert.deepEqual(calls.splice(0).map(({ op }) => op), ["caller.resolve"]);

  link = "down";
  for (const args of [["cancel", "next"], ["move", "next", "0"]])
    await assert.rejects(run(...args), failed(/Fixture is not a configured effort/));
  assert.deepEqual(calls, []);

  mkdirSync(join(home, "efforts"));
  writeFileSync(join(home, "efforts", "alias.json"), JSON.stringify({ session: "Fixture" }));
  await assert.rejects(run("cancel", "next"), failed(/Reconnect Rex before changing the queue/));
  assert.deepEqual(calls, []);
  assert.equal(applied, 6);
});
