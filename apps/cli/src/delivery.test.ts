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
import { EngineError, FINISH_OPERATION_TIMEOUT_MS, type Client, type RequestOptions } from "@effort/client-ts";
import { runDelivery } from "./delivery.ts";
import type { Output, ShellInvocation } from "./shell/run.ts";

const caller = { effort: "Fixture", block: "block:caller" };
function adapter(command: string, respond: (op: string, params: unknown) => unknown) {
  const calls: { op: string; params: unknown }[] = [];
  const output: Output[] = [];
  const timeouts: (number | undefined)[] = [];
  const sequence: string[] = [];
  const shell: ShellInvocation = {
    command, effort: "Fixture", raw: [], options: () => ({}), stdin: () => "",
    write: value => output.push(value), withInterruption: run => run(new AbortController().signal),
  };
  const client: Pick<Client, "requestEngine"> = {
    requestEngine: (async (op: string, params: unknown, _signal?: AbortSignal, options?: RequestOptions) => {
      timeouts.push(options?.timeoutMs);
      sequence.push(op);
      calls.push({ op, params });
      return respond(op, params);
    }) as Client["requestEngine"],
  };
  let local = 0;
  return {
    calls, output, timeouts, sequence, local: () => local,
    run: (options: Record<string, unknown> = {}) => runDelivery(shell, options, client, caller, "/tmp/checkout", async () => { local++; },
      async op => { sequence.push("ready:" + op); }, async () => {}),
  };
}

test("checks wait polls PR status without rerunning merge commands and preserves progress and exit status", async () => {
  let count = 0;
  const checks = adapter("checks", op => op === "pr.status"
    ? { status: "observed", pr: { n: 3, state: "OPEN", ci: count++ === 0 ? "PENDING" : "SUCCESS" }, message: "waiting for PR #3: pending" }
    : { status: "checked", availability: "pr", name: "Worker", dir: "/tmp/checkout",
      pr: { n: 3, url: "https://example.invalid/3", state: "OPEN", ci: "SUCCESS", head: "12345678", proof: null, proof_ok: false },
      checks: [], finish: [], merge_gates: [], left: ["proof"], display: '{"left":["proof"]}' });
  assert.equal(await checks.run({ wait: true, json: true }), 1);
  assert.deepEqual(checks.calls.map(({ op }) => op), ["pr.status", "pr.status", "pr.checks"]);
  assert.deepEqual(checks.timeouts, Array(3).fill(FINISH_OPERATION_TIMEOUT_MS));
  assert.deepEqual(checks.output[0], { kind: "progress", text: "waiting for PR #3: pending" });
  assert.equal(checks.output[1]?.kind, "text");
});

test("record waits for Rex readiness before one recording request", async () => {
  const record = adapter("record", () => ({ recorder: "block:r", message: "Recording requested" }));
  await record.run({ pr: "3" });
  assert.deepEqual(record.sequence, ["ready:recorder.request", "recorder.request"]);
});

test("a URL proof outside the caller's checkout uses explicitly scoped local administration before any write", async () => {
  const proof = adapter("proof", () => ({ mode: "caller" }));
  await proof.run({ target: "https://example.invalid/proof" });
  assert.deepEqual(proof.calls.map(({ op }) => op), ["proof.scope"]);
  assert.equal(proof.local(), 1);
});

test("a lost PR operation is reported without repeating the push through the standalone path", async () => {
  const pr = adapter("pr", () => { throw new EngineError("disconnected_after_dispatch", "reply lost"); });
  await assert.rejects(pr.run(), /Inspect the original branch/);
  assert.deepEqual(pr.calls.map(({ op }) => op), ["pr.open"]);
  assert.equal(pr.local(), 0);
});

test("the public CLI carries the resolved caller into one hosted PR attempt", async t => {
  const dir = mkdtempSync("/tmp/effort-cli-delivery-");
  const calls: { op: string; params: unknown }[] = [];
  let drop = false;
  let fromTerminal = true;
  const server = createServer(socket => {
    const callerNeedsRex = fromTerminal;
    let rexReady = false;
    const write = (message: object) => socket.write(JSON.stringify(message) + "\n");
    write({ link: "down", engine: "typescript", version: 1 });
    if (callerNeedsRex) {
      const reconnect = setTimeout(() => {
        rexReady = true;
        write({ link: "up", engine: "typescript", version: 1 });
      }, 100);
      socket.once("close", () => clearTimeout(reconnect));
    }
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      if (op === "ping") {
        write({ version: 1, id, result: { runtime: "typescript", protocol: { version: 1, operations: ["caller.resolve", "pr.open"] } } });
        return;
      }
      calls.push({ op, params });
      if (op === "caller.resolve") {
        assert.equal(rexReady, callerNeedsRex);
        assert.equal(params.block, callerNeedsRex ? caller.block : undefined);
        write({ version: 1, id, result: callerNeedsRex ? caller : { effort: caller.effort } });
        rexReady = false;
        write({ link: "down", engine: "typescript", version: 1 });
        return;
      }
      assert.equal(rexReady, false, "PR delivery can proceed when only the host is available");
      if (drop) {
        socket.destroy();
        return;
      }
      const result = callerNeedsRex ? {
        status: "created", branch: "worker", pr: { n: 3, url: "https://example.invalid/3" }, uncommitted: 0,
        display: "pushed worker; opened https://example.invalid/3",
      } : { status: "refused", message: "Run this command from the burst." };
      write({ version: 1, id, result });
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
  const cli = () => promisify(execFile)(process.execPath,
    [entry, "-e", "Fixture", "pr", "--title", "Fixture"], { cwd: dir, env: { ...env, ...(fromTerminal && { REX_BLOCK: caller.block }) }, timeout: 12_000 });
  const opened = await cli();
  assert.equal(opened.stdout, "pushed worker; opened https://example.invalid/3\n");
  assert.deepEqual(calls.map(call => call.op), ["caller.resolve", "pr.open"]);
  assert.deepEqual(calls[1]?.params, { ...caller, draft: false, force: false, title: "Fixture", format: "text" });

  calls.splice(0);
  drop = true;
  await assert.rejects(cli(), error => {
    const result = error as Error & { code?: number; stderr?: string };
    assert.equal(result.code, 1);
    assert.match(result.stderr ?? "", /Inspect the original branch/);
    return true;
  });
  assert.deepEqual(calls.map(call => call.op), ["caller.resolve", "pr.open"]);

  calls.splice(0);
  drop = false;
  fromTerminal = false;
  await assert.rejects(cli(), /Run this command from the burst/);
  assert.deepEqual(calls.map(call => call.op), ["caller.resolve", "pr.open"]);
  assert.deepEqual(calls[0]?.params, { effort: caller.effort });
});
