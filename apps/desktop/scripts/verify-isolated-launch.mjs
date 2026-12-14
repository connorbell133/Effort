import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [installed, suppliedEngine, buildManifest] = process.argv.slice(2);
assert.ok(installed && suppliedEngine && buildManifest, "Supply the installed desktop, outside engine and desktop test tooling manifest.");
const { _electron } = createRequire(resolve(buildManifest))("playwright-core");
const executablePath = join(resolve(installed), "rex-effort-mac");
const bundled = join(resolve(installed), "resources/engine/node/bin/rex-effort-engine");

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise(done => server.close(done));
  return port;
}

async function ping(path) {
  const socket = createConnection(path);
  try {
    let buffer = "";
    await once(socket, "connect", { signal: AbortSignal.timeout(2000) });
    socket.write('{"id":1,"op":"ping"}\n');
    for (;;) {
      const [bytes] = await once(socket, "data", { signal: AbortSignal.timeout(2000) });
      buffer += bytes.toString();
      for (const line of buffer.split("\n").slice(0, -1)) {
        const reply = JSON.parse(line);
        if (reply.id === 1) return reply.result;
      }
      buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
    }
  } finally { socket.destroy(); }
}

for (const [layout, engine] of [["bundled", bundled], ["separate", resolve(suppliedEngine)]]) {
  const dir = mkdtempSync(join(tmpdir(), "effort-desktop-launch-"));
  const socket = join(dir, "state", "serve.sock");
  const env = {
    HOME: dir, PATH: process.env.PATH, SHELL: "/bin/sh", DISPLAY: process.env.DISPLAY,
    XAUTHORITY: process.env.XAUTHORITY, TMPDIR: dir, REX_EFFORT_HOME: join(dir, "config"),
    REX_EFFORT_STATE: join(dir, "state"), REX_EFFORT_ENGINE_SOCKET: socket,
    REX_EFFORT_USER_DATA: join(dir, "desktop-profile"), REX_EFFORT_HTTP_PORT: String(await freePort()),
    ...(layout === "separate" ? { REX_EFFORT_ENGINE_ENTRY: engine } : {}),
  };
  const owner = spawn(process.execPath, [engine, "serve", "--daemon"], { cwd: dir, env, stdio: "ignore" });
  const exited = once(owner, "close");
  let app;
  try {
    for (let i = 0; i < 200 && owner.exitCode === null && !existsSync(socket); i++) await delay(50);
    assert.equal((await ping(socket)).pid, owner.pid);
    app = await _electron.launch({ executablePath, args: ["--disable-gpu", "--no-sandbox"], cwd: dir, env, timeout: 15_000 });
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    const window = await app.firstWindow({ timeout: 10_000 });
    assert.equal(new URL(window.url()).protocol, "file:");
    await window.waitForFunction(() => typeof globalThis.effortIncidents?.preview === "function", undefined, { timeout: 10_000 });
    const preview = await window.evaluate(async () => {
      const incident = { code: "renderer.boundary", frame: "renderer.dashboard" };
      await globalThis.effortIncidents.record(incident);
      return globalThis.effortIncidents.preview();
    });
    assert.ok(preview.incidents.some(row => row.code === "renderer.boundary" && row.frame === "renderer.dashboard"));
    assert.ok(existsSync(join(dir, "state", "desktop-incidents.json")), "the supplied diagnostic helper persisted the native IPC event");
    const closeDeadline = setTimeout(() => app.process().kill("SIGKILL"), 5000);
    try { await app.close(); } finally { clearTimeout(closeDeadline); }
    app = undefined;
    assert.equal((await ping(socket)).pid, owner.pid, "closing the desktop leaves the same owner running");
    console.log(`Packaged desktop started with the ${layout} engine, persisted an IPC incident and left its owner running.`);
  } finally {
    app?.process().kill("SIGKILL");
    owner.kill();
    const timeout = setTimeout(() => owner.kill("SIGKILL"), 5000).unref();
    await exited;
    clearTimeout(timeout);
    rmSync(dir, { recursive: true, force: true });
  }
}
