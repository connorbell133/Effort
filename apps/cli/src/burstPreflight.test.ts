import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("the CLI performs an approved orchestrator preflight through the existing engine", async t => {
  const dir = mkdtempSync("/tmp/effort-cli-preflight-");
  const observed: Array<{ op: string; params: unknown }> = [];
  const preview = { agent: "codex", model: "example", kind: "codex", model_source: "profile", skills: [], unavailable: [], discoverable: [] };
  const socket = createServer(peer => {
    const send = (body: object) => peer.write(JSON.stringify(body) + "\n");
    send({ version: 1, engine: "typescript", link: "up" });
    createInterface({ input: peer }).on("line", line => {
      const { op, id, params } = JSON.parse(line);
      if (op === "ping") {
        send({ id, result: { runtime: "typescript", protocol: { version: 1, operations: ["caller.resolve", "burst.check"] } } });
        return;
      }
      observed.push({ op, params });
      send({ version: 1, id, result: op === "caller.resolve" ? { effort: "Fixture" } : preview });
    });
  });
  socket.listen(join(dir, "serve.sock"));
  await once(socket, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => socket.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const cli = fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url));
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: "/usr/bin:/bin" };
  const { stdout } = await promisify(execFile)(process.execPath,
    [cli, "-e", "Fixture", "burst", "--check", "--approved", "--from-orchestrator", "--dir", dir],
    { env, cwd: dir, timeout: 12_000 });
  assert.deepEqual(JSON.parse(stdout), preview);
  assert.deepEqual(observed, [
    { op: "caller.resolve", params: { effort: "Fixture" } },
    { op: "burst.check", params: { effort: "Fixture", dir, skills: [], without: [] } },
  ]);
});
