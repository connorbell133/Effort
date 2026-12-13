import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const temp = mkdtempSync(join(tmpdir(), "effort-engine-smoke-"));
let host;
try {
  const artifact = join(temp, "engine");
  const state = join(temp, "state");
  cpSync(fileURLToPath(new URL("../dist/", import.meta.url)), artifact, { recursive: true, verbatimSymlinks: true });
  const entry = join(artifact, "bin/rex-effort");
  const env = { HOME: temp, PATH: "/usr/bin:/bin", REX_EFFORT_HOME: join(temp, "config"), REX_EFFORT_STATE: state };
  const profiles = execFileSync(process.execPath, [entry, "profiles", "--json"], { cwd: temp, env, encoding: "utf8" });
  assert.ok(JSON.parse(profiles).length > 0, "packaged defaults are readable");
  const trace = join(temp, "trace.jsonl");
  execFileSync(process.execPath, [entry, "settings", "--global", "--json"], { cwd: temp, env: { ...env, REX_EFFORT_TRACE_FILE: trace }, encoding: "utf8" });
  const traceRows = readFileSync(trace, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.ok(traceRows.some(row => row.name === "effort.cli.settings"), "packaged production dependencies export a trace");
  host = spawn(process.execPath, [entry, "serve", "--daemon"], { cwd: temp, env, stdio: ["ignore", "ignore", "inherit"] });
  const socketPath = join(state, "serve.sock");
  const deadline = Date.now() + 10_000;
  let socket;
  while (!socket && Date.now() < deadline) {
    const connecting = createConnection(socketPath);
    socket = await new Promise(resolve => {
      connecting.once("connect", () => resolve(connecting));
      connecting.once("error", () => resolve(null));
    });
    if (!socket) await sleep(40);
  }
  assert.ok(socket, "the standalone daemon opened a socket");
  const lines = createInterface({ input: socket });
  function read() {
    return once(lines, "line", { signal: AbortSignal.timeout(5_000) }).then(([line]) => JSON.parse(line));
  }
  try {
    const hello = await read();
    assert.equal(hello.version, 1);
    assert.equal(hello.engine, "typescript");
    const reply = read();
    socket.write(JSON.stringify({ id: 1, op: "ping" }) + "\n");
    const info = await reply;
    assert.equal(info.result.protocol.version, 1);
    assert.ok(info.result.protocol.operations.includes("operation.lookup"));
  } finally {
    lines.close();
    socket.destroy();
  }
  console.log("Standalone artifact resolved its defaults and answered protocol discovery");
} finally {
  if (host && host.exitCode === null && host.signalCode === null) {
    const closed = once(host, "exit", { signal: AbortSignal.timeout(10_000) }).catch(() => host.kill("SIGKILL"));
    host.kill("SIGTERM");
    await closed;
  }
  rmSync(temp, { recursive: true, force: true });
}
