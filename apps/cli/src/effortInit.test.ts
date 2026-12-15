import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { initSelection } from "./effortInit.ts";

test("init preserves exact explicit selection and declines unsupported Rex contexts", () => {
  const ambient = { REX_SESSION: "session:ambient", REX_BLOCK: "block:from-another-session" };
  assert.deepEqual(initSelection("session:explicit", ambient), { kind: "id", value: "session:explicit" });
  assert.deepEqual(initSelection(" A literal label ", ambient), { kind: "label", value: " A literal label " });
  assert.deepEqual(initSelection("", { REX_SESSION: "session:ambient" }), { kind: "id", value: "session:ambient" });
  assert.equal(initSelection("", ambient), undefined);
  for (const selector of ["", "./config.json", "config.json", "session:", "block:caller", "../A", "*", "-flag"])
    assert.equal(initSelection(selector, {}), undefined);
  assert.equal(initSelection("", { REX_SESSION: "not an ID" }), undefined);
  assert.equal(initSelection("session:explicit", { REX_EFFORT_DIRECT_ENGINE: "1" }), undefined);
});

test("the installed CLI registers only the exact live session and recovers without replay", { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "effort cli init-"));
  const clients = new Set<Socket>();
  const calls: { op: string; params: Record<string, unknown> }[] = [];
  const first = { session_id: "session:first", label: "Exact Label" };
  const next = { session_id: "session:next", label: "Other Label" };
  const output = join(root, "efforts", "Exact-Label.json");
  let sessions = [first, next];
  let receipt: Record<string, unknown> | null = null;
  let mode: "complete" | "rename" | "wrong-request" | "wrong-path" | "failed" | "operation-failed" | "drop" | "unknown" = "complete";
  const server = createServer(peer => {
    clients.add(peer);
    peer.once("close", () => clients.delete(peer));
    peer.on("error", () => {});
    const write = (payload: object) => peer.write(JSON.stringify(payload) + "\n");
    write({ link: "up", engine: "typescript", version: 1 });
    createInterface({ input: peer }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      if (op === "ping") return write({ id, result: { runtime: "typescript", protocol: {
        version: 1, operations: ["call", "effort.init", "provisioning.lookup"],
      } } });
      calls.push({ op, params });
      const reply = (result: unknown) => write({ id, version: 1, result });
      if (op === "call") return reply({ sessions });
      if (op === "provisioning.lookup") return reply(receipt);
      assert.equal(op, "effort.init");
      const { requestId } = params;
      receipt = { requestId, operation: "effort.init", phase: "complete",
        effort: { host: "local", name: "Exact-Label", session: "Exact Label", path: output } };
      if (mode === "rename") return reply({ ...receipt, effort: { host: "local", name: "Renamed-Label", session: "Renamed Label",
        path: join(root, "efforts", "Renamed-Label.json") } });
      if (mode === "wrong-request") return reply({ ...receipt, requestId: "another-request" });
      if (mode === "wrong-path") return reply({ ...receipt, effort: { host: "local", name: "Exact-Label", session: "Exact Label",
        path: join(root, "other", "Exact-Label.json") } });
      if (mode === "failed") return reply({ requestId, operation: "effort.init", phase: "failed", message: "already registered" });
      if (mode === "operation-failed") {
        receipt = null;
        return write({ id, version: 1, error: "Worker exited before confirmation", code: "operation_failed" });
      }
      if (mode === "drop" || mode === "unknown") {
        if (mode === "unknown") receipt = null;
        peer.destroy();
        return;
      }
      reply(receipt);
    });
  });
  t.after(async () => {
    for (const peer of clients) peer.destroy();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });
  const socket = join(root, "serve.sock");
  server.listen(socket);
  await once(server, "listening");

  const execute = promisify(execFile);
  const from = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const installed = join(root, "cli");
  await execute(process.execPath, [from("../scripts/build.mjs"),
    "--commands", from("../../../engine/node/src/engine/commands.json"),
    "--sdk", from("../../../packages/client-ts"), "--output", installed]);
  const cli = (args: string[], extra: Record<string, string> = {}) => execute(process.execPath,
    [join(installed, "bin", "rex-effort"), ...args], { cwd: root, timeout: 6_000, env: {
      HOME: root, REX_EFFORT_HOME: root, REX_EFFORT_STATE: root, PATH: root, ...extra,
    } });
  const call = { op: "call", params: { method: "session.list" } };
  const verifyWrite = () => {
    const requestId = calls[1]?.params.requestId;
    assert.match(String(requestId), /^[0-9a-f-]{36}$/);
    assert.deepEqual(calls.slice(0, 2), [call, { op: "effort.init", params: { host: "local", session: first.session_id, requestId } }]);
    assert.equal(calls.filter(request => request.op === "effort.init").length, 1);
    return requestId;
  };

  for (const [args, env] of [
    [["-e", first.session_id, "init"], { REX_SESSION: next.session_id, REX_BLOCK: "block:ambient" }],
    [["-e", first.label, "init"], { REX_SESSION: next.session_id }],
    [["init"], { REX_SESSION: first.session_id }],
  ] as const) {
    assert.deepEqual(await cli([...args], env), { stdout: output + "\n", stderr: "" });
    verifyWrite();
    assert.equal(calls.length, 2);
    calls.length = 0;
  }
  await assert.rejects(cli(["-e", "exact label", "init"]), { code: 1, stdout: "", stderr: "no Rex session named exact label\n" });
  assert.deepEqual(calls.splice(0), [call]);
  await assert.rejects(cli(["-e", "session:gone", "init"]), { code: 1, stdout: "", stderr: /Install rex-effort-engine/ });
  assert.deepEqual(calls.splice(0), [call]);
  sessions = [first, { ...next, label: first.label }];
  for (const selector of [first.label, first.session_id]) {
    await assert.rejects(cli(["-e", selector, "init"]), { code: 1, stdout: "", stderr: /More than one Rex session/ });
    assert.deepEqual(calls.splice(0), [call]);
  }
  sessions = [first, next];
  await assert.rejects(cli(["init"], { REX_SESSION: first.session_id, REX_BLOCK: "block:other" }),
    { code: 1, stdout: "", stderr: /Install rex-effort-engine/ });
  assert.deepEqual(calls, []);

  for (const invalid of ["rename", "wrong-request", "wrong-path"] as const) {
    mode = invalid;
    const rejected = cli(["-e", first.label, "init"]);
    await assert.rejects(rejected, { code: 1, stdout: "", stderr: /did not confirm registration.*Request [0-9a-f-]{36}/ });
    verifyWrite();
    assert.equal(calls.length, 2);
    calls.length = 0;
  }
  mode = "failed";
  await assert.rejects(cli(["-e", first.label, "init"]), { code: 1, stdout: "", stderr: "already registered\n" });
  verifyWrite();
  calls.length = 0;

  mode = "operation-failed";
  await assert.rejects(cli(["-e", first.label, "init"]), { code: 1, stdout: "",
    stderr: /Worker exited before confirmation\nThe host did not confirm registration.*Request [0-9a-f-]{36}/ });
  assert.deepEqual(calls[2], { op: "provisioning.lookup", params: { requestId: verifyWrite() } });
  assert.equal(calls.length, 3);
  calls.length = 0;

  mode = "drop";
  assert.deepEqual(await cli(["-e", first.label, "init"]), { stdout: output + "\n", stderr: "" });
  assert.deepEqual(calls[2], { op: "provisioning.lookup", params: { requestId: verifyWrite() } });
  assert.equal(calls.length, 3);
  calls.length = 0;
  mode = "unknown";
  await assert.rejects(cli(["-e", first.label, "init"]), { code: 1, stdout: "", stderr: /did not confirm registration.*Request [0-9a-f-]{36}/ });
  assert.deepEqual(calls[2], { op: "provisioning.lookup", params: { requestId: verifyWrite() } });
  assert.equal(calls.length, 3);
});
