import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const install = "Install rex-effort-engine on PATH or start the Effort engine before running this command.\n";

test("the installed CLI names an operation the running engine lacks and asks for an install only with no owner", { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "effort cli unsupported-"));
  const clients = new Set<Socket>();
  const requests: string[] = [];
  let implementation: string | undefined = "effort-python-peer";
  const server = createServer(peer => {
    clients.add(peer);
    peer.once("close", () => clients.delete(peer));
    peer.on("error", () => {});
    const write = (payload: object) => peer.write(JSON.stringify(payload) + "\n");
    write({ link: "up", engine: "typescript", version: 1 });
    createInterface({ input: peer }).on("line", line => {
      const { id, op } = JSON.parse(line);
      requests.push(op);
      if (op === "ping") return write({ id, result: { runtime: "typescript", ...implementation ? { implementation } : {},
        protocol: { version: 1, operations: ["caller.resolve", "board"] } } });
      write({ id, version: 1, error: "unexpected " + op, code: "operation_failed" });
    });
  });
  t.after(async () => {
    for (const peer of clients) peer.destroy();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  const execute = promisify(execFile);
  const from = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const installed = join(root, "cli");
  await execute(process.execPath, [from("../scripts/build.mjs"),
    "--commands", from("../../../engine/node/src/engine/commands.json"),
    "--sdk", from("../../../packages/client-ts"), "--output", installed]);
  // PATH holds no rex-effort-engine, so the private engine path cannot stand in.
  const cli = (args: string[]) => execute(process.execPath, [join(installed, "bin", "rex-effort"), ...args],
    { cwd: root, timeout: 12_000, env: { HOME: root, REX_EFFORT_HOME: root, REX_EFFORT_STATE: root, PATH: root } });

  // No owner and no engine executable: the install message is the right advice.
  await assert.rejects(cli(["-e", "Fixture", "hold", "db:fixture"]), { code: 1, stdout: "", stderr: install });

  server.listen(join(root, "serve.sock"));
  await once(server, "listening");

  // A running owner that refuses the operation: say which operation, and that this engine lacks it.
  await assert.rejects(cli(["settings", "--global", "--json"]), { code: 1, stdout: "",
    stderr: "The running Effort engine (effort-python-peer) does not support settings.global. " +
      "Update the Effort engine, or switch to one that supports it.\n" });
  assert.deepEqual(requests.filter(op => op !== "ping"), []);

  // An older owner that names no implementation gets the same diagnosis without a name.
  implementation = undefined;
  await assert.rejects(cli(["settings", "--global"]), { code: 1, stdout: "",
    stderr: "The running Effort engine does not support settings.global. Update the Effort engine, or switch to one that supports it.\n" });
});
