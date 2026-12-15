import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient, type TerminalAttachParams } from "@effort/client-ts";
import { socketTransport } from "@effort/client-ts/node";
import { prepareRexTerminal, RexTerminal } from "./rexTerminal.ts";

test("the owning engine authorizes an actual native Unix socket without carrying terminal bytes", { timeout: 35_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-224-native-"));
  const socketPath = join(dir, "Local Rex.sock");
  const hostState = join(dir, "state");
  const ownerPath = join(hostState, "serve.sock");
  const control: string[] = [];
  const terminalBytes: Buffer[] = [];
  const snapshot = readFileSync(new URL("./fixtures/normal.snapshot", import.meta.url));
  const ack = Buffer.alloc(32);
  ack[0] = 129;
  const terminal = createServer();
  const sessions = new Set<import("node:stream").Duplex>();
  let grid = { columns: 80, rows: 24, owner: null };
  terminal.on("upgrade", (request, socket, head) => {
    sessions.add(socket);
    socket.once("close", () => sessions.delete(socket));
    socket.on("error", () => {});
    const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " + accept + "\r\nSec-WebSocket-Protocol: " + request.headers["sec-websocket-protocol"] + "\r\n\r\n");
    function send(data: string | Buffer) {
      const payload = Buffer.from(data);
      const opcode = typeof data === "string" ? 0x81 : 0x82;
      const header = payload.length < 126 ? Buffer.of(opcode, payload.length)
        : Buffer.of(opcode, 126, payload.length >> 8, payload.length & 255);
      socket.write(Buffer.concat([header, payload]));
    }
    let bytes = Buffer.from(head);
    function receive() {
      while (bytes.length >= 2) {
        const opcode = bytes[0] & 15;
        let length = bytes[1] & 127, offset = 2;
        if (length === 126) {
          if (bytes.length < 4) return;
          length = bytes.readUInt16BE(2);
          offset = 4;
        }
        assert.notEqual(length, 127);
        if (bytes.length < offset + 4 + length) return;
        assert.ok(bytes[1] & 128);
        const mask = bytes.subarray(offset, offset + 4);
        const payload = Buffer.from(bytes.subarray(offset + 4, offset + 4 + length));
        bytes = bytes.subarray(offset + 4 + length);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        if (opcode === 8) {
          socket.end(Buffer.of(0x88, 0));
          return;
        }
        if (request.url === "/api/data") {
          assert.deepEqual(payload, Buffer.of(1));
          send(ack);
          send(snapshot);
        } else {
          const msg = JSON.parse(payload.toString());
          if (msg.type === "hello") {
            assert.equal(msg.api_revision, 31);
            assert.equal(msg.api_min_revision, 31);
            send('{"type":"welcome"}');
            continue;
          }
          control.push(msg.method);
          if (msg.method === "com.superlogical.terminal.write") terminalBytes.push(Buffer.from(msg.payload.args.data));
          if (msg.method === "com.superlogical.terminal.resize") grid = { ...grid, ...msg.payload.args };
          if (msg.method === "session.attach") assert.equal(msg.payload.session_id, "session:fixture");
          if (msg.method === "data.connect") assert.equal(msg.payload.block_id, "block:worker");
          const result = msg.method === "com.superlogical.terminal.size" ? grid : { ticket: "" };
          send(JSON.stringify({ type: "response", id: msg.id, payload: result }));
        }
      }
    }
    socket.on("data", data => { bytes = Buffer.concat([bytes, data]); receive(); });
    receive();
  });
  const readyNative = once(terminal, "listening");
  terminal.listen(socketPath);
  await readyNative;
  t.after(() => {
    for (const socket of sessions) socket.destroy();
    terminal.close();
  });
  mkdirSync(join(dir, "efforts"));
  mkdirSync(hostState);
  const effort = "Fixture", block = "block:worker", session = "session:fixture";
  writeFileSync(join(dir, "efforts", effort + ".json"), JSON.stringify({ session: "Baseline", auto_detach: false, nudge_max: 0 }));
  writeFileSync(join(dir, "rex.json"), JSON.stringify({ sid: session, ids: {} }));
  writeFileSync(join(dir, "events.jsonl"), "");
  writeFileSync(join(dir, "blocks.json"), JSON.stringify({
    [block]: { block: { block_id: block, label: "Worker", creator_name: "com.superlogical.terminal" },
      status: { records: [{ app: "codex", state: "working" }] }, process: { foreground: { cwd: dir, name: "fixture" } } },
  }));
  const metadata = join(dir, "native-status.json");
  const endpoint = pathToFileURL(socketPath).href.replace(/^file:/, "unix:");
  writeFileSync(metadata, JSON.stringify({ endpoint, host_id: "rex-fixture", api_revision: 31 }));
  const smokeRex = readFileSync(new URL("../../../../engine/node/scripts/fixtures/smoke-rex.cjs", import.meta.url), "utf8")
    .replace("process.env.EFFORT_BURST_FIXTURE", JSON.stringify(dir))
    .replace('if (op === "do" && args[0] === "--all") {', `
if (op === "server" && args[0] === "status") reply(read("native-status.json"));
else if (op === "session" && args[0] === "inspect") reply({ session_id: settings.sid });
else if (op === "block" && args[0] === "inspect") {
  if (option("-s") !== settings.sid) throw Error("wrong session");
  reply({ session_id: settings.sid, block: { ...read("blocks.json")[args.at(-2)].block, host_id: "rex-fixture" } });
}
else if (op === "do" && args[0] === "--all") {`);
  writeFileSync(join(dir, "rex"), "#!" + process.execPath + "\n" + smokeRex, { mode: 0o700 });
  const env = {
    HOME: dir, PATH: [dir, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    REX_EFFORT_HOME: dir, REX_EFFORT_STATE: hostState,
  };
  const entry = fileURLToPath(new URL("../../../../bin/rex-effort-engine", import.meta.url));
  const owner = spawn(process.execPath, [entry, "serve", "--daemon"], { cwd: dir, env, stdio: ["ignore", "ignore", "pipe"] });
  const stopped = once(owner, "close");
  let diagnostics = "";
  owner.stderr.setEncoding("utf8").on("data", data => { diagnostics += data; });
  t.after(async () => {
    owner.kill();
    await stopped;
    rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 240 && !existsSync(ownerPath) && owner.exitCode === null; i++) await delay(25);
  assert.ok(existsSync(ownerPath), diagnostics);
  const requests: { id: number; op: string; params?: object }[] = [];
  const connect = socketTransport(ownerPath);
  let ownerReady = () => {};
  const readyOwner = new Promise<void>(resolve => { ownerReady = resolve; });
  const client = createClient({
    connect(receiver) {
      const raw = connect(receiver);
      return { close: raw.close, write(line) { requests.push(JSON.parse(line)); raw.write(line); } };
    },
    onState(up) { if (up) ownerReady(); },
  });
  t.after(() => client.stop());
  client.start();
  await readyOwner;
  const target: TerminalAttachParams = { host: "local", effort, block };
  const authorize = (selection: TerminalAttachParams) => client.requestEngine("terminal.attach", selection);
  let requested = requests.length;
  await assert.rejects(prepareRexTerminal({ ...target, host: "remote" }, authorize), /Unsupported terminal target/);
  assert.equal(requests.length, requested);
  await assert.rejects(
    prepareRexTerminal(target, async selection => ({ ...await authorize(selection), block: "block:other" })),
    /mismatched native terminal attachment/,
  );
  await assert.rejects(client.requestEngine("terminal.attach", { ...target, host: "remote" as "local" }), { code: "invalid_request" });
  await assert.rejects(authorize({ ...target, session: "session:foreign" }), { code: "operation_failed" });

  requested = requests.length;
  const start = await prepareRexTerminal(target, authorize);
  assert.deepEqual(requests.slice(requested).map(({ op, params }) => ({ op, params })), [{ op: "terminal.attach", params: target }]);
  const baseline = new RexTerminal({ socketPath, session, block, rexHost: "rex-fixture", apiRevision: 31 });
  const integrated = start();
  t.after(() => { baseline.close(); integrated.close(); });
  assert.deepEqual(await baseline.read(), { kind: "snapshot", bytes: snapshot });
  assert.deepEqual(await integrated.read(), { kind: "snapshot", bytes: snapshot });
  const before = requests.length;
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  async function measure(stream: RexTerminal) {
    const input = [], resize = [];
    for (let i = 0; i < 9; i++) {
      const initial = control.length;
      let start = performance.now();
      await stream.input("a🪴");
      input.push(performance.now() - start);
      assert.deepEqual(control.slice(initial), ["com.superlogical.terminal.write"]);
      const size = await stream.size();
      start = performance.now();
      await stream.resize(90, 30, size.revision);
      resize.push(performance.now() - start);
      assert.deepEqual(control.slice(initial + 2), ["com.superlogical.terminal.resize", "com.superlogical.terminal.size"]);
    }
    return { typingMedianMs: median(input), resizeMedianMs: median(resize) };
  }
  const direct = await measure(baseline);
  const authorized = await measure(integrated);
  assert.equal(requests.length, before, "no owner requests for ordinary terminal I/O");
  assert.equal(terminalBytes.length, 18);
  assert.ok(terminalBytes.every(bytes => bytes.equals(Buffer.from("a🪴"))));
  await integrated.refresh();
  assert.equal((await integrated.read()).kind, "snapshot");
  assert.deepEqual(requests.at(-1), { version: 1, id: requests.at(-1)?.id, op: "terminal.attach", params: { ...target, session } });
  const oldDataConnects = control.filter(op => op === "data.connect").length;
  writeFileSync(metadata, JSON.stringify({ endpoint, host_id: "rex-other", api_revision: 31 }));
  await assert.rejects(integrated.refresh(), { code: "operation_failed" });
  assert.equal(control.filter(op => op === "data.connect").length, oldDataConnects);
  console.log(JSON.stringify({ mockedRexUnixSocket: true, direct, authorized, ownerRequestsDuringTypingAndResize: 0 }));
});
