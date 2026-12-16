import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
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
  const record = adapter("record", () => ({ status: "requested", pr: "repo/fixture#3", recorder: "block:r", message: "Recording requested" }));
  await record.run({ pr: "3" });
  assert.deepEqual(record.sequence, ["ready:recorder.request", "recorder.request"]);
  assert.deepEqual(record.output, [{ kind: "text", text: "Recording requested" }]);
});

test("recorder acknowledgement must confirm the requested action and PR", async () => {
  const options = { pr: "repo/fixture#3", url: "https://example.invalid/proof" };
  const valid = { status: "recorded", pr: options.pr, recorder: "worker", message: "recorded repo/fixture#3 by worker" };
  const acknowledged = adapter("recorded", () => valid);
  await acknowledged.run(options);
  assert.deepEqual(acknowledged.output, [{ kind: "text", text: valid.message }]);
  const blocked = adapter("record-blocked", () => ({ ...valid, status: "blocked", pr: "#3", message: "record-blocked recorded for #3 by worker" }));
  await blocked.run({ pr: "3", text: ["no", "server"] });
  assert.deepEqual(blocked.output, [{ kind: "text", text: "record-blocked recorded for #3 by worker" }]);

  const refused = adapter("recorded", () => ({ status: "refused", message: "Recorder does not own this request." }));
  await assert.rejects(refused.run(options), { message: "Recorder does not own this request." });
  assert.deepEqual(refused.output, []);

  for (const reply of [null, { ...valid, status: "blocked" }, { ...valid, pr: "repo/other#3" }, { ...valid, pr: "repo/fixture#30" },
    { status: "uncertain", message: "Rex did not confirm." }, { status: "unavailable", message: "Recorder state could not be written." }]) {
    const recorder = adapter("recorded", () => reply);
    await assert.rejects(recorder.run(options), /did not confirm the recorder answer for PR "repo\/fixture#3" in effort "Fixture"/);
    assert.deepEqual(recorder.calls.map(({ op }) => op), ["recorder.answer"]);
    assert.deepEqual(recorder.output, []);
    assert.equal(recorder.local(), 0);
  }
  const lost = adapter("record-blocked", () => {
    throw new EngineError("operation_failed", "Worker stopped before confirming.", { afterDispatch: true });
  });
  await assert.rejects(lost.run({ pr: "#3", text: ["no", "server"] }), /Worker stopped before confirming\.\nThe host did not confirm/);
  const timedOut = adapter("record", () => { throw new EngineError("timeout_after_dispatch", "reply timed out"); });
  await assert.rejects(timedOut.run({ pr: "3" }), /did not confirm the recording request/);
  assert.deepEqual(timedOut.calls.map(({ op }) => op), ["recorder.request", "recorder.lookup"]);
});

test("a lost recorder reply is recovered by reading the same request ID", async () => {
  const record = adapter("record", (op, params) => {
    if (op === "recorder.request") throw new EngineError("disconnected_after_dispatch", "reply lost");
    assert.equal(op, "recorder.lookup");
    assert.deepEqual(params, { ...caller, operation: "recorder.request", requestId: "fixed-id" });
    return { operation: "recorder.request", requestId: "fixed-id",
      result: { status: "requested", pr: "repo/fixture#3", recorder: "worker", message: "Recording requested" } };
  });
  await record.run({ pr: "3", request_id: "fixed-id" });
  assert.deepEqual(record.calls.map(({ op }) => op), ["recorder.request", "recorder.lookup"]);
  assert.deepEqual(record.output, [{ kind: "text", text: "Recording requested" }]);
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

test("the installed CLI verifies the caller and attempts hosted PR delivery while the Rex link is down", async t => {
  const dir = mkdtempSync("/tmp/effort-cli-delivery-");
  const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
  const artifact = join(dir, "installed");
  execFileSync(process.execPath, [path("../scripts/build.mjs"), "--commands", path("../../../engine/node/src/engine/commands.json"),
    "--sdk", path("../../../packages/client-ts"), "--output", artifact], { cwd: dir, stdio: "pipe" });
  const resolvedCaller = { ...caller, block: "block:successor" };
  const calls: { op: string; params: unknown }[] = [];
  let drop = false;
  let fromTerminal = true;
  let waitingForRex = false;
  const server = createServer(socket => {
    const callerNeedsRex = fromTerminal;
    let rexReady = false;
    const write = (message: object) => socket.write(JSON.stringify(message) + "\n");
    write({ link: "down", engine: "typescript", version: 1 });
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      if (op === "ping") {
        write({ id, result: { runtime: "typescript", protocol: { version: 1, operations: ["caller.resolve", "pr.open"] } } });
        return;
      }
      calls.push({ op, params });
      if (op === "caller.resolve") {
        assert.equal(params.block, callerNeedsRex ? caller.block : undefined);
        if (waitingForRex && !rexReady) {
          write({ version: 1, id, code: "operation_failed", error: "Rex is still starting" });
          const timer = setTimeout(() => {
            rexReady = true;
            write({ link: "up", engine: "typescript", version: 1 });
          }, 75);
          socket.once("close", () => clearTimeout(timer));
          return;
        }
        write({ version: 1, id, result: callerNeedsRex ? resolvedCaller : { effort: caller.effort } });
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

  const entry = join(artifact, "bin", "rex-effort");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: "/usr/bin:/bin" };
  const cli = () => promisify(execFile)(process.execPath,
    [entry, "-e", "Fixture", "pr", "--title", "Fixture"], { cwd: dir, env: { ...env, ...(fromTerminal && { REX_BLOCK: caller.block }) }, timeout: 12_000 });
  const opened = await cli();
  assert.equal(opened.stdout, "pushed worker; opened https://example.invalid/3\n");
  assert.deepEqual(calls.map(call => call.op), ["caller.resolve", "pr.open"]);
  assert.deepEqual(calls[1]?.params, { ...resolvedCaller, draft: false, force: false, title: "Fixture", format: "text" });

  calls.splice(0);
  waitingForRex = true;
  assert.equal((await cli()).stdout, opened.stdout);
  assert.deepEqual(calls.map(call => call.op), ["caller.resolve", "caller.resolve", "pr.open"]);
  assert.deepEqual(calls[0]?.params, calls[1]?.params);
  assert.deepEqual(calls[2]?.params, { ...resolvedCaller, draft: false, force: false, title: "Fixture", format: "text" });

  calls.splice(0);
  waitingForRex = false;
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

test("installed recorder commands never replay a mutation whose reply was lost", { timeout: 15_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-cli-recorder-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
  const artifact = join(dir, "installed");
  execFileSync(process.execPath, [path("../scripts/build.mjs"), "--commands", path("../../../engine/node/src/engine/commands.json"),
    "--sdk", path("../../../packages/client-ts"), "--output", artifact], { cwd: dir, stdio: "pipe" });

  const calls: { op: string; params: unknown }[] = [];
  const operations = ["caller.resolve", "recorder.request", "recorder.answer"];
  const server = createServer(socket => {
    const write = (value: object) => socket.write(JSON.stringify(value) + "\n");
    write({ link: "up", engine: "typescript", version: 1 });
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      if (op === "ping") return write({ id, result: { runtime: "typescript", protocol: { version: 1, operations } } });
      calls.push({ op, params });
      if (op === "caller.resolve") return write({ version: 1, id, result: caller });
      socket.destroy();
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const entry = join(artifact, "bin", "rex-effort");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_BLOCK: caller.block, PATH: dir };
  const pr = "repo/fixture#3";
  for (const [argv, op, params, kind] of [
    [["record", pr], "recorder.request", {}, "recording request"],
    [["recorded", pr, "https://example.invalid/proof"], "recorder.answer", { kind: "recorded", text: "https://example.invalid/proof" }, "recorder answer"],
    [["record-blocked", pr, "no", "server"], "recorder.answer", { kind: "record_blocked", text: "no server" }, "recorder answer"],
  ] as const) {
    await assert.rejects(promisify(execFile)(process.execPath, [entry, "-e", caller.effort, ...argv], { cwd: dir, env, timeout: 5000 }), error => {
      const result = error as Error & { code?: number; stdout: string; stderr: string };
      assert.equal(result.code, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `The host did not confirm the ${kind} for PR "${pr}" in effort "Fixture".` +
        " Check the Board and the recorder's terminal before trying again.\n");
      return true;
    });
    assert.deepEqual(calls.splice(0), [{ op: "caller.resolve", params: caller }, { op, params: { ...caller, pr, ...params } }]);
  }
});


test("installed scoped delivery keeps secrets and local files off the daemon socket", async t => {
  const dir = realpathSync(mkdtempSync("/tmp/effort-cli-scoped-"));
  const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
  const artifact = join(dir, "installed");
  execFileSync(process.execPath, [path("../scripts/build.mjs"), "--commands", path("../../../engine/node/src/engine/commands.json"),
    "--sdk", path("../../../packages/client-ts"), "--output", artifact], { cwd: dir, stdio: "pipe" });
  const tools = join(dir, "bin");
  mkdirSync(tools);
  const log = join(dir, "calls.jsonl");
  const config = join(dir, "custom effort.json");
  const receipt = join(dir, "receipt.json");
  const accepted = join(dir, "accepted");
  const fingerprint = "c".repeat(64);
  writeFileSync(join(tools, "rex-effort-engine"), `#!${process.execPath}
const fs = require("node:fs");
if (process.argv[2] !== "caller-delivery") process.exit(2);
const work = JSON.parse(fs.readFileSync(0, "utf8"));
const { op, params } = work.request;
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ ...work, account: process.env.GH_CONFIG_DIR === "caller-account" }) + "\\n");
const response = {
  "caller.resolve": { effort: "Fixture", block: "block:caller" },
  "proof.post": { status: "posted", pr: { n: 3, url: "https://example.invalid/3" }, head: "abc", display: "proof posted" },
  "upkeep.preview": { lines: ["archive first"], resources: [{ id: "block:first", fingerprint: ${JSON.stringify(fingerprint)} }] },
  "upkeep.apply": { lines: ["could not archive"], resources: [{ id: "block:first", status: "failed" }] },
};
if (op === "recorder.request") {
  const result = { status: "requested", pr: params.pr, recorder: "Fixture recorder", message: "recording requested" };
  if (process.env.EFFORT_INTERRUPT_FIXTURE !== "unconfirmed")
    fs.writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ operation: op, requestId: params.requestId, result }));
  const keep = setInterval(() => {}, 1000);
  process.once("SIGTERM", () => {
    clearInterval(keep);
    if (process.env.EFFORT_INTERRUPT_FIXTURE === "settled") console.log(JSON.stringify({ result }));
  });
  fs.writeFileSync(${JSON.stringify(accepted)}, "queued");
} else if (op === "recorder.lookup") {
  const path = ${JSON.stringify(receipt)};
  console.log(JSON.stringify({ result: fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")) : null }));
} else {
  console.log(JSON.stringify({ result: response[op] }));
}
`, { mode: 0o700 });
  let connections = 0;
  const server = createServer(socket => { connections++; socket.destroy(); });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const entry = join(artifact, "bin", "rex-effort");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: tools, GH_CONFIG_DIR: "caller-account" };
  const cli = (...args: string[]) => promisify(execFile)(process.execPath, [entry, "-e", config, ...args], { cwd: dir, env });
  assert.equal((await cli("proof", "post", "relative-proof.md")).stdout, "proof posted\n");
  await assert.rejects(cli("archive", "--yes"), error => {
    const failure = error as Error & { code: number; stdout: string };
    assert.equal(failure.code, 1);
    assert.equal(failure.stdout, "could not archive\n");
    return true;
  });
  const requests = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(requests.map(row => row.request.op), ["caller.resolve", "proof.post", "caller.resolve", "upkeep.preview", "upkeep.apply"]);
  assert.ok(requests.every(row => row.selection === config && row.account));
  assert.deepEqual(requests[1]?.request.params, { ...caller, cwd: dir, target: "relative-proof.md", format: "text" });
  assert.deepEqual(requests[4]?.request.params.expected, [{ id: "block:first", fingerprint }]);
  for (const mode of ["settled", "receipt", "unconfirmed"] as const) {
    await t.test("an interrupted scoped recording reports " + mode, async () => {
      rmSync(accepted, { force: true });
      rmSync(receipt, { force: true });
      writeFileSync(log, "");
      const proc = spawn(process.execPath, [entry, "-e", config, "record", "owner/repo#3", "--request-id", mode], {
        cwd: dir, env: { ...env, EFFORT_INTERRUPT_FIXTURE: mode },
      });
      const done = once(proc, "close");
      let stdout = "", stderr = "";
      proc.stdout!.on("data", bytes => { stdout += bytes.toString(); });
      proc.stderr!.on("data", bytes => { stderr += bytes.toString(); });
      const deadline = setTimeout(() => proc.kill("SIGKILL"), 7000);
      try {
        for (let i = 0; i < 200 && proc.exitCode === null; i++) {
          try { if (readFileSync(accepted, "utf8") === "queued") break; } catch { /* Wait until the child handles SIGTERM. */ }
          await delay(25);
        }
        assert.equal(readFileSync(accepted, "utf8"), "queued");
        proc.kill("SIGINT");
        if (mode === "unconfirmed") {
          assert.deepEqual(await done, [1, null]);
          assert.equal(stdout, "");
          assert.match(stderr, /did not confirm the recording request.* Request unconfirmed\.\n/);
        } else {
          assert.deepEqual(await done, [0, null], stderr);
          assert.equal(stdout, "recording requested\n");
          assert.equal(stderr, "");
        }
        const submitted = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line).request);
        assert.deepEqual(submitted.map(({ op }: { op: string }) => op),
          mode === "settled" ? ["caller.resolve", "recorder.request"] : ["caller.resolve", "recorder.request", "recorder.lookup"]);
        assert.equal(submitted[1].params.requestId, mode);
        if (mode !== "settled") assert.equal(submitted[2].params.requestId, mode);
      } finally {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
        await done;
        clearTimeout(deadline);
      }
    });
  }
  assert.equal(connections, 0);
});
