import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./scripted-rex.mjs", import.meta.url));
const until = async (what, check) => {
  for (let i = 0; i < 100; i++) { if (check()) return; await delay(50); }
  assert.fail(`never saw ${what}`);
};
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("closing a session or stopping the server also ends what its workers started", async t => {
  const dir = mkdtempSync(join(tmpdir(), "scripted-rex-"));
  const env = { ...process.env, REX_SERVER: `unix://${join(dir, "s")}` };
  const server = spawn(process.execPath, [script, "server", "run", "--listen", env.REX_SERVER, "--state-dir", join(dir, "state")], { env, stdio: "inherit" });
  t.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await until("the socket", () => existsSync(join(dir, "s")));
  const call = (method, params) => JSON.parse(execFileSync(process.execPath, [script, "api", "call", method, JSON.stringify(params)], { env, encoding: "utf8" }));
  // The worker waits on a child of its own, as worker-b.sh's `read` or a real build would.
  const worker = async name => {
    const session_id = call("session.create", { label: name }).session_id;
    const file = join(dir, name);
    call("session.new_block", { session_id, label: "Worker", options: { cwd: dir, command: ["/bin/bash", "-c", 'sleep 60 & echo "$$ $!" > "$1.new"; mv "$1.new" "$1"; wait', "worker", file] } });
    await until("the worker's child", () => existsSync(file));
    const pids = readFileSync(file, "utf8").trim().split(" ").map(Number);
    assert.ok(pids.every(alive));
    return { session_id, pids };
  };
  const first = await worker("first"), second = await worker("second");
  execFileSync(process.execPath, [script, "session", "kill", first.session_id], { env });
  await until("the first worker and its child gone", () => !first.pids.some(alive));
  assert.ok(second.pids.every(alive), "another session's worker keeps running");
  server.kill("SIGTERM");
  await until("the second worker and its child gone", () => !second.pids.some(alive));
});
