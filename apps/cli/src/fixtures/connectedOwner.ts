import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import { promisify } from "node:util";

export async function assertServiceThroughOwner(t: TestContext, entry: string) {
  const dir = mkdtempSync("/tmp/effort-cli-owner-");
  const requests: { op: string; params: Record<string, unknown> }[] = [];
  const server = createServer(socket => {
    const write = (message: object) => socket.write(JSON.stringify(message) + "\n");
    let rexReady = false;
    let reconnect: NodeJS.Timeout | undefined;
    socket.once("close", () => clearTimeout(reconnect));
    const reconnectRex = () => {
      rexReady = false;
      write({ link: "down", engine: "typescript", version: 1 });
      reconnect = setTimeout(() => {
        rexReady = true;
        write({ link: "up", engine: "typescript", version: 1 });
      }, 150);
    };
    reconnectRex();
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      if (op === "ping") {
        write({ version: 1, id, result: { runtime: "typescript", protocol: { version: 1, operations: ["caller.resolve", "service.start"] } } });
        return;
      }
      requests.push({ op, params });
      if (op === "caller.resolve") {
        assert.equal(rexReady, true, "resolving an ambient block requires a live Rex session");
        reconnectRex();
        write({ version: 1, id, result: { effort: "Fixture", block: "block:caller" } });
        return;
      }
      assert.equal(op, "service.start");
      assert.equal(rexReady, true, "the Rex operation must wait until the link is ready");
      write({ version: 1, id, result: { status: "done", value: {
        block: "block:service", name: "fixture", cwd: dir, port: 32001, label: "services/fixture",
      } } });
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_BLOCK: "block:caller", PATH: "/usr/bin:/bin" };
  const { stdout } = await promisify(execFile)(process.execPath,
    [entry, "-e", "Fixture", "service", "start", "fixture", "--json", "--", "printf", "hello"], { cwd: dir, env, timeout: 12_000 });
  assert.equal(JSON.parse(stdout).cmd, "printf hello");
  assert.deepEqual(requests.map(request => request.op), ["caller.resolve", "service.start"]);
  assert.deepEqual(requests[0]?.params, { effort: "Fixture", block: "block:caller" });
  assert.equal(requests[1]?.params.callerBlock, "block:caller");
}
