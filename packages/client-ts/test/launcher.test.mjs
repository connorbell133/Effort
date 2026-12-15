import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { engineInvocation, ensureEngineReady, startEngineRelay } from "../dist/launcher.js";
import { socketTransport } from "../dist/node.js";

function temporaryDirectory(t) {
  // Keep the fixture Unix socket within the system path length limit.
  const directory = mkdtempSync("/tmp/effort-launcher-");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writeExecutable(file, body) {
  writeFileSync(file, "#!/bin/sh\n" + body, { mode: 0o700 });
}

test("select an explicit executable, explicit bundled Node, or PATH", async t => {
  const directory = temporaryDirectory(t);
  const executable = join(directory, "another engine; fixture");
  const env = { PATH: directory, TEST_MODE: "connect-only" };
  const bundledNode = { runtime: "/fixture/Electron", entry: "/fixture/bundled engine", electron: true };
  const args = ["argument with spaces", "$(literal)"];
  assert.deepEqual(engineInvocation(args, { executable, bundledNode, env }), { file: executable, args, env });
  assert.deepEqual(engineInvocation(args, { bundledNode, env }), {
    file: bundledNode.runtime, args: [bundledNode.entry, ...args], env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
  });
  assert.deepEqual(engineInvocation(args, { bundledNode: { entry: bundledNode.entry, electron: false }, env }), {
    file: process.execPath, args: [bundledNode.entry, ...args], env,
  });
  assert.deepEqual(engineInvocation(args, { env }), { file: "rex-effort-engine", args, env });

  const only = `
    [ "$#" = "2" ] && [ "$1" = "serve" ] && [ "$2" = "--$TEST_MODE" ] || exit 15
    [ -z "\${ELECTRON_RUN_AS_NODE+x}" ] || exit 16
    printf '%s\\r\\n' '{"version":1,"engine":"typescript","link":"down"}'
    read -r unused || :
  `;
  writeExecutable(executable, only);
  writeExecutable(join(directory, "rex-effort-engine"), only);
  await ensureEngineReady({ executable, bundledNode, env, mode: "connect-only" });
  await ensureEngineReady({ env, mode: "connect-only" });
});

test("reports missing executables, early exit, deadline and cancellation", async t => {
  const directory = temporaryDirectory(t);
  const executable = join(directory, "fixture");
  await assert.rejects(ensureEngineReady({ executable }), { code: "ENOENT" });

  writeExecutable(executable, "exit 78\n");
  await assert.rejects(ensureEngineReady({ executable }), /before readiness \(exit 78\)/);

  writeExecutable(executable, 'echo "$$" > "$PID_FILE"\nread -r unused\n');
  const pidFile = join(directory, "probe.pid");
  await assert.rejects(ensureEngineReady({ executable, env: { PID_FILE: pidFile }, timeoutMs: 300 }), /did not become ready/);
  assert.throws(() => process.kill(Number(readFileSync(pidFile)), 0), { code: "ESRCH" });

  const abort = new AbortController();
  const reason = Error("Stop startup");
  const pending = ensureEngineReady({ executable, env: { PID_FILE: pidFile }, signal: abort.signal });
  abort.abort(reason);
  await assert.rejects(pending, error => error === reason);
  await assert.rejects(ensureEngineReady({ executable, signal: abort.signal }), error => error === reason);
});

test("relay shutdown leaves the existing socket owner available", { timeout: 10_000 }, async t => {
  const directory = temporaryDirectory(t);
  const socketPath = join(directory, "owner.sock");
  const server = createServer(socket => {
    socket.write('{"version":1,"engine":"typescript","link":"down"}\n');
    socket.on("error", () => socket.destroy());
  });
  await new Promise(resolve => server.listen(socketPath, resolve));
  t.after(() => server.close());

  const entry = join(directory, "relay.mjs");
  writeFileSync(entry, `
    import { createConnection } from "node:net";
    import assert from "node:assert/strict";
    assert.deepEqual(process.argv.slice(2), ["serve", "--connect"]);
    const owner = createConnection(process.env.OWNER_SOCKET);
    owner.pipe(process.stdout);
    process.stdin.pipe(owner);
  `);
  const options = { bundledNode: { entry }, env: { OWNER_SOCKET: socketPath } };
  const relay = startEngineRelay(options);
  t.after(() => relay.kill("SIGKILL"));
  const closed = once(relay, "close");
  const lines = createInterface({ input: relay.stdout });
  const [line] = await once(lines, "line");
  assert.equal(JSON.parse(line).link, "down");
  // Both probes attach to the same configured owner.
  await Promise.all([ensureEngineReady(options), ensureEngineReady(options)]);
  relay.stdin.end();
  assert.deepEqual(await closed, [0, null]);

  const greeting = Promise.withResolvers();
  const direct = socketTransport(socketPath)({ line: greeting.resolve, closed() {} });
  try {
    assert.equal(JSON.parse(await greeting.promise).engine, "typescript");
  } finally {
    direct.close();
  }
});

test("a relay can hand its diagnostics to the caller instead of inheriting them", async t => {
  const directory = temporaryDirectory(t);
  const executable = join(directory, "fixture");
  writeExecutable(executable, 'echo "The Effort engine cannot start: fixture" >&2\nexit 75\n');
  const relay = startEngineRelay({ executable, stderr: "pipe" });
  let stderr = "";
  relay.stderr.setEncoding("utf8").on("data", chunk => (stderr += chunk));
  const [code] = await once(relay, "close");
  assert.equal(code, 75);
  assert.equal(stderr, "The Effort engine cannot start: fixture\n");
  assert.equal(startEngineRelay({ executable }).stderr, null, "stderr is inherited by default");
});
