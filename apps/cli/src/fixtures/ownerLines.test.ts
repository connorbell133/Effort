import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, createServer, Socket } from "node:net";
import { ownerLines } from "./ownerLines.ts";
import test from "node:test";

test("the fixture reader handles a forwarded reset and a late socket reset", () => {
  const socket = new Socket();
  const lines = ownerLines(socket);
  const seen: string[] = [];
  let closes = 0;
  lines.on("line", line => seen.push(line));
  lines.on("close", () => { closes++; });
  socket.emit("data", Buffer.from('{"op":"board"}\n{"op":"incomplete"'));

  const reset = Object.assign(new Error("client reset"), { code: "ECONNRESET" });
  // readline forwards the input's error before the socket's own handler.
  assert.doesNotThrow(() => socket.emit("error", reset));
  assert.equal(closes, 1);
  assert.ok(socket.destroyed);
  assert.deepEqual(seen, ['{"op":"board"}']);
  // A reset received after readline closes must also be treated as disconnect.
  assert.doesNotThrow(() => socket.emit("error", reset));
  assert.equal(closes, 1);
});

test("a fixture owner disconnects after a loopback client reset", { timeout: 5000 }, async t => {
  const seen: string[] = [];
  const errors: string[] = [];
  let received!: () => void;
  const firstLine = new Promise<void>(resolve => { received = resolve; });
  let closed!: () => void;
  const disconnected = new Promise<void>(resolve => { closed = resolve; });
  const server = createServer(socket => {
    // The existing snapshot fixture listens for transport errors on the socket itself.
    socket.on("error", error => errors.push((error as NodeJS.ErrnoException).code ?? ""));
    socket.once("close", closed);
    ownerLines(socket).on("line", line => {
      seen.push(line);
      received();
    });
    socket.write("ready\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const client = connect(address.port, "127.0.0.1");
  t.after(() => {
    client.destroy();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  await once(client, "data");
  client.write('{"op":"board"}\n');
  await firstLine;
  client.resetAndDestroy();
  await disconnected;
  // A loopback reset can produce either a close alone or ECONNRESET before close.
  assert.ok(errors.length <= 1 && errors.every(code => code === "ECONNRESET"));
  assert.deepEqual(seen, ['{"op":"board"}']);
});

test("fixture reader does not suppress unexpected transport or request errors", () => {
  const socket = new Socket();
  const lines = ownerLines(socket);
  const unexpected = Object.assign(new Error("unexpected transport failure"), { code: "EIO" });
  assert.throws(() => socket.emit("error", unexpected), error => error === unexpected);
  lines.on("line", line => JSON.parse(line));
  assert.throws(() => lines.emit("line", "incomplete"), SyntaxError);
  socket.destroy();
});
