import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "node:test";
import { EngineError, type Client } from "@effort/client-ts";
import { runCleanup } from "./cleanup.ts";
import type { Output, ShellInvocation } from "./shell/run.ts";

type Calls = { op: string; params: Record<string, unknown> }[];
const candidate = { id: "a".repeat(64), fingerprint: "b".repeat(64), label: "Worker" };
const preview = { lines: ["would retire Worker"], resources: [candidate] };

function make(command: string, respond: (op: string) => unknown) {
  const calls: Calls = [], output: Output[] = [], readiness: string[] = [];
  const shell: ShellInvocation = {
    command, effort: "Fixture", raw: [], options: () => ({}), stdin: () => "", write: value => output.push(value),
    withInterruption: run => run(new AbortController().signal),
  };
  const client: Pick<Client, "requestEngine"> = {
    requestEngine: (async (op: string, params: Record<string, unknown>) => {
      assert.equal(readiness.at(-1), op);
      calls.push({ op, params });
      return respond(op);
    }) as Client["requestEngine"],
  };
  return { calls, output, run: (args: Record<string, unknown> = {}) => runCleanup(shell, args, client, "Fixture", async op => { readiness.push(op); }, "block:caller") };
}

test("archived waits for its operation to become ready", async () => {
  const command = make("archived", () => []);
  await command.run();
  assert.deepEqual(command.calls.map(call => call.op), ["archived"]);
  assert.deepEqual(command.output, [{ kind: "text", text: "nothing archived" }]);
});

test("archive preview preserves the original text and does not apply", async () => {
  const command = make("archive", () => preview);
  await command.run();
  assert.deepEqual(command.calls.map(call => call.op), ["upkeep.preview"]);
  assert.equal(command.calls[0]?.params.action, "close");
  assert.deepEqual(command.output, [{ kind: "text", text: "would retire Worker\nrex-effort archive --yes does it" }]);
});

test("explicit retirement applies only the preview fingerprints and returns failed partial results", async () => {
  const command = make("retire", op => op === "upkeep.preview" ? preview : {
    lines: ["retired Worker", "could not archive Helper"], resources: [{ status: "applied" }, { status: "failed" }],
  });
  assert.equal(await command.run({ block: "Worker", json: true }), 1);
  assert.deepEqual(command.calls.map(call => call.op), ["upkeep.preview", "upkeep.apply"]);
  assert.equal(command.calls[0]?.params.block, "Worker");
  assert.deepEqual(command.calls[1]?.params.expected, [{ id: candidate.id, fingerprint: candidate.fingerprint }]);
  assert.equal(command.calls[1]?.params.actor, "block:caller");
  assert.deepEqual(command.output, [{ kind: "json", value: ["retired Worker", "could not archive Helper"] }]);
});

test("cleanup does not replay an apply after a lost response", async () => {
  const command = make("sweep", op => {
    if (op === "upkeep.preview") return preview;
    throw new EngineError("disconnected_after_dispatch", "connection closed");
  });
  await assert.rejects(command.run({ yes: true, skip: ["Keep"] }), /Preview the effort again/);
  assert.deepEqual(command.calls.map(call => call.op), ["upkeep.preview", "upkeep.apply"]);
  assert.deepEqual(command.calls[1]?.params.skip, ["Keep"]);
});

test("reopen accepts a saved agent name without a live terminal lookup", async () => {
  const result = { effort: "Fixture", block: "block:new", session: "Fixture", agent: "block:original", reopened: true };
  const command = make("reopen", () => ({ status: "done", value: result }));
  await command.run({ agent: "Previous Worker" });
  assert.deepEqual(command.calls.map(call => call.op), ["terminal.reopen"]);
  assert.equal(command.calls[0]?.params.target, "Previous Worker");
  assert.match(String(command.calls[0]?.params.requestId), /^[a-f0-9-]{36}$/);
  assert.deepEqual(command.output, [{ kind: "text", text: "reopened Previous Worker in block:new" }]);
});

test("the public CLI sends preview fingerprints to the owner and does not replay a dropped apply", async t => {
  const dir = mkdtempSync("/tmp/effort-cli-cleanup-");
  const requests: Calls = [];
  let drop = false;
  const server = createServer(socket => {
    const write = (message: object) => socket.write(JSON.stringify(message) + "\n");
    let ready = false;
    write({ link: "down", engine: "typescript", version: 1 });
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      if (op === "ping") {
        write({ version: 1, id, result: { runtime: "typescript", protocol: { version: 1,
          operations: ["caller.resolve", "upkeep.preview", "upkeep.apply"] } } });
        return;
      }
      requests.push({ op, params });
      if (op !== "caller.resolve") assert.ok(ready, "cleanup must wait for Rex after host-only caller resolution");
      if (op === "upkeep.apply" && drop) {
        socket.destroy();
        return;
      }
      const result = op === "caller.resolve" ? { effort: "Fixture", block: "block:caller" }
        : op === "upkeep.preview" ? preview
        : { lines: ["retired Worker"], resources: [{ id: candidate.id, label: "Worker", status: "applied" }] };
      write({ version: 1, id, result });
      if (op === "caller.resolve") {
        const reconnect = setTimeout(() => {
          ready = true;
          write({ link: "up", engine: "typescript", version: 1 });
        }, 100);
        socket.once("close", () => clearTimeout(reconnect));
      }
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const entry = fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url));
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: "/usr/bin:/bin" };
  const cli = (...args: string[]) => promisify(execFile)(process.execPath,
    [entry, "-e", "Fixture", ...args], { cwd: dir, env, timeout: 12_000 });
  const applied = await cli("retire", "Worker", "--json");
  assert.deepEqual(JSON.parse(applied.stdout), ["retired Worker"]);
  assert.deepEqual(requests.map(row => row.op), ["caller.resolve", "upkeep.preview", "upkeep.apply"]);
  assert.deepEqual(requests[2]?.params.expected, [{ id: candidate.id, fingerprint: candidate.fingerprint }]);

  requests.splice(0);
  drop = true;
  await assert.rejects(cli("retire", "Worker"), error => {
    const result = error as Error & { code?: number; stderr?: string };
    assert.equal(result.code, 1);
    assert.match(result.stderr ?? "", /Preview the effort again/);
    return true;
  });
  assert.deepEqual(requests.map(row => row.op), ["caller.resolve", "upkeep.preview", "upkeep.apply"]);
});
