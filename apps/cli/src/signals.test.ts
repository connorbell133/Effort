import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("installed signal commands use the owner and do not repeat dispatched sends", { timeout: 15_000 }, async t => {
  const cwd = mkdtempSync("/tmp/effort-cli-signals-");
  const source = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
  const installed = join(cwd, "installed");
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync(process.execPath, [source("../scripts/build.mjs"),
    "--commands", source("../../../engine/node/src/engine/commands.json"),
    "--sdk", source("../../../packages/client-ts"), "--output", installed], { cwd, stdio: "pipe" });

  const requests: { op: string; params: Record<string, unknown> }[] = [];
  const peers = new Set<Socket>();
  const queued = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const waitingForRex = Promise.withResolvers<void>();
  let rexReady = true;
  const waitingRequests: string[] = [];
  const operations = ["caller.resolve", "block.sendLocal", "signal.ask", "signal.done", "signal.wait", "checkout.run", "checkout.tryHold"];
  const server = createServer(socket => {
    peers.add(socket);
    socket.once("close", () => peers.delete(socket));
    const write = (value: object) => socket.write(JSON.stringify(value) + "\n");
    write({ link: rexReady ? "up" : "down", engine: "typescript", version: 1 });
    if (!rexReady) waitingForRex.resolve();
    const input = createInterface({ input: socket });
    input.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "ECONNRESET") throw error;
    });
    input.on("line", line => {
      const { id, op, params } = JSON.parse(line);
      const reply = (result: object) => write({ version: 1, id, result });
      if (op === "ping") return write({ id, result: { runtime: "typescript", protocol: { version: 1, operations } } });
      if (!rexReady) waitingRequests.push(op);
      requests.push({ op, params });
      if (op === "caller.resolve") return reply({ effort: "Fixture", block: "block:successor" });
      if (op === "checkout.tryHold") return reply({ status: "busy", taken: ["db:fixture (held by Holder)"] });
      if (op === "signal.ask") return reply({ text: "Question recorded" });
      if (op === "signal.done") return reply({ text: "Report recorded" });
      if (op === "signal.wait") return reply(params.timeout === 0
        ? { text: "Timed out waiting for worker", exitCode: 124 } : { text: "worker is done" });
      if (op === "block.sendLocal") {
        if (params.target === "drop-reply") return socket.destroy();
        if (params.target === "queued") {
          socket.once("close", () => cancelled.resolve());
          return queued.resolve();
        }
        return reply({ status: "delivered", message: "sent to worker" });
      }
      write({ version: 1, id, error: "unexpected request", code: "operation_failed" });
    });
  });
  server.listen(join(cwd, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    for (const peer of peers) peer.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const entry = join(installed, "bin", "rex-effort");
  const env = { HOME: cwd, REX_EFFORT_HOME: cwd, REX_EFFORT_STATE: cwd, REX_BLOCK: "block:original", PATH: cwd };
  function start(...args: string[]) {
    const child = spawn(process.execPath, [entry, "-e", "Fixture", ...args], {
      cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL",
    });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", text => { stdout += text; });
    child.stderr.setEncoding("utf8").on("data", text => { stderr += text; });
    const finished = once(child, "close").then(([status, signal]) => ({ status, signal, stdout, stderr }));
    return { child, finished };
  }
  function run(...args: string[]) {
    const offset = requests.length;
    const { child, finished } = start(...args);
    return { child, finished: finished.then(({ status, signal, stdout, stderr }) => {
      assert.equal(signal, null, stderr);
      const [caller, operation, ...extra] = requests.slice(offset);
      assert.deepEqual(caller, { op: "caller.resolve", params: { effort: "Fixture", block: "block:original" } });
      assert.deepEqual(extra, [], "the installed client must dispatch the command exactly once");
      assert.ok(operation);
      return { status, stdout, stderr, operation };
    }) };
  }
  const sent = await run("send", "worker", "one message", "--force").finished;
  assert.deepEqual(sent, { status: 0, stdout: "sent to worker\n", stderr: "", operation: {
    op: "block.sendLocal", params: { effort: "Fixture", target: "worker", text: "one message", timeout: 600,
      queue: false, force: true, caller: { block: "block:original" } },
  } });
  const question = await run("ask", "ship", "today?").finished;
  assert.deepEqual(question, { status: 0, stdout: "Question recorded\n", stderr: "", operation: {
    op: "signal.ask", params: { effort: "Fixture", block: "block:original", text: "ship today?" },
  } });
  const report = await run("done").finished;
  assert.deepEqual(report, { status: 0, stdout: "Report recorded\n", stderr: "", operation: {
    op: "signal.done", params: { effort: "Fixture", block: "block:original" },
  } });
  const completed = await run("wait", "worker", "--until", "done", "--timeout", "5").finished;
  assert.deepEqual(completed, { status: 0, stdout: "worker is done\n", stderr: "", operation: {
    op: "signal.wait", params: { effort: "Fixture", target: "worker", until: "done", timeout: 5 },
  } });
  const expired = await run("wait", "worker", "--until", "ask", "--timeout", "0").finished;
  assert.deepEqual(expired, { status: 124, stdout: "", stderr: "Timed out waiting for worker\n", operation: {
    op: "signal.wait", params: { effort: "Fixture", target: "worker", until: "ask", timeout: 0 },
  } });
  const lost = await run("send", "drop-reply", "do not repeat").finished;
  assert.equal(lost.status, 1);
  assert.equal(lost.stdout, "");
  assert.match(lost.stderr, /check the block before sending/i);
  assert.equal(lost.operation.op, "block.sendLocal");
  assert.equal(lost.operation.params.target, "drop-reply");

  const sending = run("send", "queued", "must not replay", "--queue");
  await Promise.race([queued.promise, sending.finished.then(() => assert.fail("send exited before queueing"))]);
  assert.equal(sending.child.kill("SIGINT"), true);
  const interruption = await sending.finished;
  await cancelled.promise;
  assert.equal(interruption.status, 130);
  assert.equal(interruption.stdout, "");
  assert.match(interruption.stderr, /check the block before sending/i);
  assert.equal(interruption.operation.op, "block.sendLocal");
  assert.equal(interruption.operation.params.queue, true);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    await t.test("a busy installed hold exits by " + signal + " between attempts", async () => {
      const offset = requests.length;
      const waiting = start("hold", "--wait", "db:fixture");
      await Promise.race([once(waiting.child.stderr, "data"), waiting.finished.then(() => assert.fail("hold exited before waiting"))]);
      assert.equal(waiting.child.kill(signal), true);
      assert.deepEqual(await waiting.finished, {
        status: null, signal, stdout: "", stderr: "waiting: db:fixture (held by Holder)\n",
      });
      assert.deepEqual(requests.slice(offset).map(request => request.op), ["caller.resolve", "checkout.tryHold"]);
    });
  }

  rexReady = false;
  const awaitingRex = start("send", "worker", "never dispatched");
  await Promise.race([waitingForRex.promise, awaitingRex.finished.then(() => assert.fail("send exited before connecting"))]);
  assert.equal(awaitingRex.child.kill("SIGINT"), true);
  assert.deepEqual(await awaitingRex.finished, { status: 130, signal: null, stdout: "", stderr: "Cancelled.\n" });
  assert.deepEqual(waitingRequests, [], "no caller resolution or mutation ran while the Rex link was unavailable");
});
