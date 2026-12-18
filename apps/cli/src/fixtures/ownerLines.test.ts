import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, createServer, Socket } from "node:net";
import { ownerLines } from "./ownerLines.ts";
import test from "node:test";

test("a fixture owner treats a client reset as disconnect after observed complete lines", { timeout: 5000 }, async t => {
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
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const client = connect(address.port, "127.0.0.1");
  t.after(() => client.destroy());
  await once(client, "data");
  client.write('{"op":"board"}\n');
  await firstLine;
  client.write('{"op":"incomplete"');
  client.resetAndDestroy();
  await disconnected;
  assert.deepEqual(errors, ["ECONNRESET"]);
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
