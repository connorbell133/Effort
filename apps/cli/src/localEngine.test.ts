import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { withCliEngine } from "./localEngine.ts";

test("the terminal keepalive reconnects to a surviving owner and starts a replacement after real loss", { timeout: 8000 }, async t => {
  const state = mkdtempSync(join(tmpdir(), "effort-reconnect-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const path = join(state, "serve.sock");
  const launched = join(state, "launched");
  const executable = join(state, "alternative engine");
  writeFileSync(executable, `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const { createServer } = require("node:net");
const { join } = require("node:path");
const args = process.argv.slice(2);
if (JSON.stringify(args) !== '["serve","--connect"]') process.exit(2);
appendFileSync(join(process.env.REX_EFFORT_STATE, "launched"), "started\\n");
createServer(socket => socket.write('{"link":"up","engine":"typescript"}\\n'))
  .listen(join(process.env.REX_EFFORT_STATE, "serve.sock"));
`, { mode: 0o700 });
  for (const [name, value] of Object.entries({ REX_EFFORT_STATE: state, REX_EFFORT_ENGINE_EXECUTABLE: executable })) {
    const prior = process.env[name];
    process.env[name] = value;
    t.after(() => { if (prior === undefined) delete process.env[name]; else process.env[name] = prior; });
  }
  const sockets = new Set<Socket>();
  const owner = createServer(socket => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    socket.write('{"link":"up","engine":"typescript"}\n');
  }).listen(path);
  await once(owner, "listening");
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    if (owner.listening) await new Promise<void>(resolve => owner.close(() => resolve()));
  };
  t.after(close);
  await withCliEngine(async (client, waitFor) => {
    await delay(650);
    for (const socket of sockets) socket.destroy();
    await once(owner, "connection");
    await waitFor("portfolio");
    assert.equal(client.connectionState(), "ready");
    assert.equal(existsSync(launched), false, "the original owner was still listening at the keepalive tick");
    await close();
    await delay(100);
    await waitFor("portfolio");
    assert.equal(client.connectionState(), "ready");
    assert.equal(readFileSync(launched, "utf8"), "started\n", "the configured executable started one replacement owner");
  }, { operation: "portfolio", keepOwner: true });
});
