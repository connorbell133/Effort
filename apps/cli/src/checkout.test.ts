import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import type { Client } from "@effort/client-ts";
import { runCheckout } from "./checkout.ts";
import type { Output, ShellInvocation } from "./shell/run.ts";

test("service start keeps CLI JSON and routes it to the engine with the caller's directory", async () => {
  const output: Output[] = [];
  const requested: Array<{ op: string; params: Record<string, unknown> }> = [];
  const client = {
    async requestEngine(op: string, params: Record<string, unknown>) {
      requested.push({ op, params });
      return { status: "done", value: { block: "block:service", name: "fixture", cwd: "/repo/tmp", port: 32001, label: "services/fixture" } };
    },
  } as unknown as Client;
  const shell: ShellInvocation = {
    command: "service", effort: "Fixture", raw: [],
    options: () => undefined,
    stdin: () => "",
    write: value => output.push(value),
    withInterruption: work => work(new AbortController().signal),
  };
  await runCheckout(shell, { name: "fixture", dir: "tmp", command: ["printf", "hello"], json: true }, client, "Fixture", {
    cwd: "/repo", block: "block:caller",
  });
  assert.equal(requested.length, 1);
  const { op, params } = requested[0]!;
  assert.equal(op, "service.start");
  assert.match(String(params.requestId), /^[a-f0-9-]{36}$/);
  const { requestId, ...withoutId } = params;
  assert.deepEqual(withoutId, { effort: "Fixture", name: "fixture", cwd: "/repo/tmp", words: ["printf", "hello"], callerBlock: "block:caller" });
  assert.deepEqual(output, [{ kind: "json", value: {
    block: "block:service", name: "fixture", cwd: "/repo/tmp", port: 32001, label: "services/fixture", cmd: "printf hello",
  } }]);
});

test("a waiting hold does not retry a request whose reply was lost", async () => {
  const lost = Object.assign(Error("confirmation was lost"), { code: "disconnected_after_dispatch" });
  const ops: string[] = [];
  const client = {
    async requestEngine(op: string) { ops.push(op); throw lost; },
  } as unknown as Client;
  const shell: ShellInvocation = {
    command: "hold", effort: "Fixture", raw: [],
    options: () => undefined,
    stdin: () => "",
    write: () => assert.fail("A lost reply must not produce success"),
    withInterruption: work => work(new AbortController().signal),
  };
  await assert.rejects(runCheckout(shell, { items: ["port:3000"], wait: true }, client, "Fixture", { cwd: "/repo", block: "block:caller" }),
    { code: "disconnected_after_dispatch" });
  assert.deepEqual(ops, ["checkout.tryHold"]);
});

test("the public CLI waits for Rex before resolving a caller and before starting a service", async t => {
  const dir = mkdtempSync("/tmp/effort-cli-owner-");
  const requests: { op: string; params: Record<string, unknown> }[] = [];
  const server = createServer(socket => {
    const write = (message: object) => socket.write(JSON.stringify(message) + "\n");
    let rexReady = false;
    let reconnect: NodeJS.Timeout | undefined;
    socket.once("close", () => clearTimeout(reconnect));
    const reconnectRex = () => {
      rexReady = false;
      write({ link: "down", engine: "typescript", version: 1 });
      reconnect = setTimeout(() => {
        rexReady = true;
        write({ link: "up", engine: "typescript", version: 1 });
      }, 150);
    };
    reconnectRex();
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      if (op === "ping") {
        write({ version: 1, id, result: { runtime: "typescript", protocol: { version: 1, operations: ["caller.resolve", "service.start"] } } });
        return;
      }
      requests.push({ op, params });
      if (op === "caller.resolve") {
        assert.equal(rexReady, true, "resolving an ambient block requires a live Rex session");
        reconnectRex();
        write({ version: 1, id, result: { effort: "Fixture", block: "block:caller" } });
        return;
      }
      assert.equal(op, "service.start");
      assert.equal(rexReady, true, "the Rex operation must wait until the link is ready");
      write({ version: 1, id, result: { status: "done", value: {
        block: "block:service", name: "fixture", cwd: dir, port: 32001, label: "services/fixture",
      } } });
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const entry = fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url));
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_BLOCK: "block:caller", PATH: "/usr/bin:/bin" };
  const { stdout } = await promisify(execFile)(process.execPath,
    [entry, "-e", "Fixture", "service", "start", "fixture", "--json", "--", "printf", "hello"], { cwd: dir, env, timeout: 12_000 });
  assert.equal(JSON.parse(stdout).cmd, "printf hello");
  assert.deepEqual(requests.map(request => request.op), ["caller.resolve", "service.start"]);
  assert.deepEqual(requests[0]?.params, { effort: "Fixture", block: "block:caller" });
  assert.equal(requests[1]?.params.callerBlock, "block:caller");
});
