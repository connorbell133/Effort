import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("approved CLI preflight, queue and uncertain launch share the public engine client", async t => {
  const dir = mkdtempSync("/tmp/effort-cli-preflight-");
  const observed: Array<{ op: string; params: Record<string, unknown> }> = [];
  const preview = { agent: "codex", model: "example", kind: "codex", model_source: "profile", skills: [], unavailable: [], discoverable: [] };
  const socket = createServer(peer => {
    const send = (body: object) => peer.write(JSON.stringify(body) + "\n");
    send({ version: 1, engine: "typescript", link: "up" });
    createInterface({ input: peer }).on("line", line => {
      const { op, id, params } = JSON.parse(line);
      if (op === "ping") {
        send({ id, result: { runtime: "typescript", protocol: { version: 1, operations: ["caller.resolve", "burst.check", "burst.create"] } } });
        return;
      }
      observed.push({ op, params });
      if (op === "burst.create") {
        if (params.task === "Late rejection")
          return send({ version: 1, id, error: "Rejected after dispatch", code: "unsupported_operation" });
        if (params.task === "Wrong request" || params.task === "Unknown phase")
          return send({ version: 1, id, result: { effort: params.effort,
            requestId: params.task === "Wrong request" ? "different-request" : params.requestId,
            phase: params.task === "Unknown phase" ? "other" : "started", name: "Example",
            label: "Example block", block: "block:example" } });
        if (params.task === "Lose the reply") return peer.destroy();
        if (params.task === "Empty receipt") return send({ version: 1, id, result: null });
        send({ version: 1, id, result: { phase: "queued", effort: params.effort, requestId: params.requestId,
          name: "Queued", queueId: "queue-1", after: params.after, afterName: "Prior" } });
        return;
      }
      send({ version: 1, id, result: op === "caller.resolve" ? { effort: "Fixture" } : preview });
    });
  });
  socket.listen(join(dir, "serve.sock"));
  await once(socket, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => socket.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const cli = fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url));
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: "/usr/bin:/bin" };
  const run = (...args: string[]) => promisify(execFile)(process.execPath,
    [cli, "-e", "Fixture", "burst", "--approved", ...args], { env, cwd: dir, timeout: 12_000 });
  const { stdout } = await run("--check", "--from-orchestrator", "--dir", dir);
  assert.deepEqual(JSON.parse(stdout), preview);
  assert.deepEqual(observed, [
    { op: "caller.resolve", params: { effort: "Fixture" } },
    { op: "burst.check", params: { effort: "Fixture", dir, skills: [], without: [] } },
  ]);
  const queued = await run("Queue it", "--after", "Prior");
  assert.equal(queued.stdout, "queued Queued after Prior: it starts in its checkout once rex-effort accept Prior\n");
  assert.equal(queued.stderr, "");
  await assert.rejects(run("Lose the reply", "--from-orchestrator", "--dir", dir),
    (error: Error & { code: number; stdout: string; stderr: string }) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.match(error.stderr, /Burst request [\da-f-]{36}/);
      return true;
    });
  await assert.rejects(run("Empty receipt", "--from-orchestrator", "--dir", dir),
    (error: Error & { code: number; stdout: string; stderr: string }) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.match(error.stderr, /Burst request [\da-f-]{36}/);
      return true;
    });
  for (const task of ["Late rejection", "Wrong request", "Unknown phase"]) {
    const start = observed.length;
    await assert.rejects(run(task, "--from-orchestrator", "--dir", dir),
      (error: Error & { code: number; stdout: string; stderr: string }) => {
        assert.equal(error.code, 1);
        assert.equal(error.stdout, "");
        const sent = observed.slice(start);
        assert.deepEqual(sent.map(row => row.op), ["caller.resolve", "burst.create"]);
        assert.ok(error.stderr.includes(String(sent[1].params.requestId)));
        return true;
      });
  }
  const launches = observed.filter(row => row.op === "burst.create").map(row => row.params);
  assert.deepEqual(launches.map(row => row.task), ["Queue it", "Lose the reply", "Empty receipt", "Late rejection", "Wrong request", "Unknown phase"]);
  assert.equal(launches[0].after, "Prior");
  assert.match(String(launches[0].requestId), /^[\da-f-]{36}$/);
  assert.notEqual(launches[0].requestId, launches[1].requestId);
  assert.deepEqual(observed.slice(0, 8).map(row => row.op), [
    "caller.resolve", "burst.check", "caller.resolve", "burst.create", "caller.resolve", "burst.create", "caller.resolve", "burst.create",
  ]);
});
