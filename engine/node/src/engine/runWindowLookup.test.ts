import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { RunWindowParams } from "../shared/runWindowProtocol.ts";
import { operationFingerprint } from "./operationJournal.ts";
import { createRunWindowOperations } from "./runWindow.ts";

const input = {
  effort: "Example Board", requestId: "run-check", block: "block:source",
  command: "fixture text", requireCwd: true,
} satisfies RunWindowParams;
const session = "session:fixture";
const opened = { block_ids: ["block:created"], window_id: "window:created" };
const done = { status: "done", value: { session, block: "block:created", window: "window:created" } };
const lookup = (params: RunWindowParams = input) => ({
  effort: params.effort, requestId: params.requestId, fingerprint: operationFingerprint(params),
});
const doNotPrepare = () => assert.fail("A receipt read must not prepare a window");
const snapshotPath = (dir: string) => join(dir, "window-run-receipts", input.requestId + ".json");
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "effort-run-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a lookup for a request that never reached its owner performs no write or Run", async t => {
  const dir = fixture(t);
  const owner = createRunWindowOperations(doNotPrepare, dir);
  assert.equal(await owner.lookupRunWindow(lookup()), null);
  assert.equal(await owner.lookupRunWindow(lookup()), null);
  assert.equal(existsSync(dirname(snapshotPath(dir))), false);
});

test("the durable intent precedes dispatch and duplicate activation cannot open another window", async t => {
  const dir = fixture(t);
  let markEntered!: () => void;
  const entered = new Promise<void>(resolve => { markEntered = resolve; });
  let finish!: (value: typeof opened) => void;
  const outcome = new Promise<typeof opened>(resolve => { finish = resolve; });
  let opens = 0;
  const owner = createRunWindowOperations(params => {
    assert.deepEqual(params, input);
    return {
      session,
      open: () => {
        opens++;
        assert.equal(JSON.parse(readFileSync(snapshotPath(dir), "utf8")).outcome.status, "pending");
        markEntered();
        return outcome;
      },
    };
  }, dir);
  const running = owner.runWorkflowOperation("window.run", input);
  try {
    await Promise.race([entered, running.then(() => assert.fail("Run settled before its operation started"))]);
    const bytes = readFileSync(snapshotPath(dir), "utf8");
    assert.doesNotMatch(bytes, /fixture text/);
    assert.deepEqual((await owner.lookupRunWindow(lookup()))?.result, { status: "pending" });
    assert.equal(readFileSync(snapshotPath(dir), "utf8"), bytes, "lookup is read-only while the runner holds its lock");
    assert.equal((await owner.runWorkflowOperation("window.run", input)).status, "in_progress");
    assert.equal(opens, 1);
  } finally {
    finish(opened);
    await running;
  }

  const restarted = createRunWindowOperations(doNotPrepare, dir);
  assert.deepEqual(await restarted.lookupRunWindow(lookup()), {
    operation: "window.run", host: hostname(), ...lookup(), result: done,
  });
  assert.deepEqual(await restarted.runWorkflowOperation("window.run", input), done);
  assert.equal(opens, 1);
  await assert.rejects(restarted.runWorkflowOperation("window.run", { ...input, command: "different fixture" }),
    { code: "invalid_request" });
});

test("a runner that loses its acknowledgement leaves an unresolved receipt across restart", async t => {
  const dir = fixture(t);
  let attempts = 0;
  const owner = createRunWindowOperations(() => ({
    session,
    open: () => {
      attempts++;
      throw Error("fixture runner lost the acknowledgement after starting");
    },
  }), dir);
  assert.equal((await owner.runWorkflowOperation("window.run", input)).status, "uncertain");
  const bytes = readFileSync(snapshotPath(dir), "utf8");
  const restarted = createRunWindowOperations(doNotPrepare, dir);
  assert.deepEqual((await restarted.lookupRunWindow(lookup()))?.result, { status: "pending" });
  assert.equal((await restarted.runWorkflowOperation("window.run", input)).status, "uncertain");
  assert.equal(readFileSync(snapshotPath(dir), "utf8"), bytes);
  assert.equal(attempts, 1);
});

test("the original effort, source, command, cwd requirement and owner must match", async t => {
  const dir = fixture(t);
  const create = createRunWindowOperations(() => ({ session, open: () => opened }), dir);
  await create.runWorkflowOperation("window.run", input);
  const read = createRunWindowOperations(doNotPrepare, dir).lookupRunWindow;
  const identity = lookup();
  for (const different of [
    { ...identity, effort: "Other Board" },
    { ...identity, requestId: "different-request" },
    lookup({ ...input, block: "block:other" }),
    lookup({ ...input, command: "fixture text\n" }),
    lookup({ ...input, requireCwd: false }),
    lookup({ ...input, requireCwd: undefined }),
  ]) assert.equal(await read(different), null);

  const path = snapshotPath(dir);
  const prior = JSON.parse(readFileSync(path, "utf8"));
  for (const changed of [
    { ...prior, host: hostname() + "-other" },
    { ...prior, requestId: "other-id" },
    { ...prior, resources: { session, block: "block:other" } },
    { ...prior, outcome: { ...prior.outcome, value: { ...done.value, window: "/tmp/not-a-window" } } },
  ]) {
    writeFileSync(path, JSON.stringify(changed));
    assert.equal(await read(identity), null);
  }
  writeFileSync(path, JSON.stringify({ ...prior, host: undefined }));
  await assert.rejects(read(identity), /no owner identity/);
  writeFileSync(path, JSON.stringify(prior));
  assert.deepEqual((await read(identity))?.result, done);
});

test("the private socket advertises and answers Run receipt lookup with Rex down after reconnect and owner restart", {
  timeout: 20_000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-run-wire-"));
  const cleanups: (() => void | Promise<void>)[] = [];
  t.after(async () => {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const state = join(dir, "state");
  const address = join(state, "serve.sock");
  const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
  // A disconnected Rex stub shadows every real Rex installation. Only the fake runner below can create a receipt.
  writeFileSync(join(dir, "rex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const env = {
    HOME: dir, PATH: [dir, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    REX_EFFORT_HOME: dir, REX_EFFORT_STATE: state, TMPDIR: dir,
  };
  const firstOwner = await startOwner();
  const first = await socketClient(firstOwner.socket);
  const fake = createRunWindowOperations(() => ({ session, open: () => opened }), state);
  await fake.runWorkflowOperation("window.run", input); // Simulate a saved outcome whose Run reply was lost.
  first.close();
  await firstOwner.stop();

  const restarted = await startOwner();
  try {
    const next = await socketClient(restarted.socket);
    try {
      assert.equal(next.greeting.link, "down");
      const ping = await next.request("ping");
      assert.ok(ping.result.protocol.operations.includes("window.run.lookup"));
      const result = await next.request("window.run.lookup", lookup());
      assert.deepEqual(result.result, { operation: "window.run", host: hostname(), ...lookup(), result: done });
      const wrong = await next.request("window.run.lookup", { ...lookup(), effort: "Other Board" });
      assert.equal(wrong.result, null);
      assert.ok(next.events.every(event => event !== "window_created"), "lookup emitted a write event");
      const invalid = await next.request("window.run.lookup", { ...lookup(), command: input.command });
      assert.equal(invalid.code, "invalid_request");
    } finally { next.close(); }
  } finally { await restarted.stop(); }

  async function startOwner() {
    const owner = spawn(process.execPath, [entry, "serve", "--daemon"], { env, cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
    const stopped = once(owner, "close");
    let stderr = "";
    owner.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
    const stopOwner = async () => {
      owner.kill("SIGTERM");
      await stopped;
    };
    cleanups.push(stopOwner);
    // A Unix socket path can exist before listen() accepts connections.
    const deadline = performance.now() + 5_000;
    let lastError: unknown;
    while (performance.now() < deadline && owner.exitCode === null && owner.signalCode === null) {
      const socket = createConnection(address);
      try {
        await once(socket, "connect", { signal: AbortSignal.timeout(Math.max(1, Math.ceil(deadline - performance.now()))) });
        cleanups.push(() => { socket.destroy(); });
        return { socket, stop: stopOwner };
      } catch (error) {
        socket.destroy();
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ECONNREFUSED") throw error;
        lastError = error;
      }
      await delay(20);
    }
    throw new Error("Fixture owner did not accept a connection: " + stderr, { cause: lastError });
  }

  async function socketClient(socket: Socket) {
    socket.setTimeout(5_000, () => socket.destroy(Error("fixture receipt socket timed out")));
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    const readFrame = async () => {
      const frame = await lines.next();
      assert.equal(frame.done, false, "private owner closed before returning a result");
      return JSON.parse(frame.value);
    };
    const greeting = await readFrame();
    let id = 0;
    const events: string[] = [];
    return {
      greeting, events, close: () => socket.destroy(),
      async request(op: string, params?: object) {
        const requestId = ++id;
        const request = params ? { version: 1, id: requestId, op, params } : { id: requestId, op };
        socket.write(JSON.stringify(request) + "\n");
        for (;;) {
          const frame = await readFrame();
          if (frame.id === requestId) return frame;
          if (frame.event) events.push(frame.event.event);
        }
      },
    };
  }
});
