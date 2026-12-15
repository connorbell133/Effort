import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { helperRefusal } from "./desktopWorkflow.ts";

const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));

/** A local owner that answers ping like a released owner: no implementation name, optional capabilities. */
async function olderOwner(t: import("node:test").TestContext, state: string, protocol?: object) {
  mkdirSync(state, { recursive: true });
  const server = createServer(socket => {
    createInterface({ input: socket }).on("line", line => {
      const { id, op } = JSON.parse(line);
      if (op === "ping") socket.write(JSON.stringify({ id, result: { runtime: "typescript", ...(protocol ? { protocol } : {}) } }) + "\n");
      else socket.end();
    });
  });
  server.listen(join(state, "serve.sock"));
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
}

test("the installed desktop workflow accepts a scoped operation through the private engine", async t => {
  // A short path keeps the Unix socket under the platform length limit.
  const directory = realpathSync(mkdtempSync("/tmp/effort-desktop-workflow-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // Asynchronous, so the fixture owner in this process can answer the helper's probe.
  const run = async (op: string, params: object) => JSON.parse((await promisify(execFile)(process.execPath, [entry, "desktop-workflow", op, JSON.stringify(params)], {
    cwd: directory,
    env: { ...process.env, HOME: directory, REX_EFFORT_HOME: join(directory, "config"), REX_EFFORT_STATE: join(directory, "state") },
    encoding: "utf8",
  })).stdout);
  // With no owner the helper refuses: the request belongs to an engine owner, not to a second executor.
  const orphan = await run("project.inspect", { host: "local", checkout: directory });
  assert.equal(orphan.code, "unsupported_operation");
  assert.match(orphan.message, /No supported engine owner/);

  await olderOwner(t, join(directory, "state"));
  const inspected = await run("project.inspect", { host: "local", checkout: directory });
  assert.equal(inspected.result.root, directory);
  assert.equal((await run("checkout.action", { effort: "Fixture", action: "unknown", path: directory })).code, "invalid_request");
  assert.equal((await run("settings.unset", { scope: { kind: "global" }, key: "burst.hosts" })).code, "unsupported_operation");
});

test("the helper acts only for a Node owner that lacks the operation", () => {
  assert.match(helperRefusal(null, "burst.create")!, /No supported engine owner/);
  assert.match(helperRefusal({ implementation: "effort-python-peer", operations: ["board"] }, "burst.create")!, /not the supplied Node engine/);
  assert.match(helperRefusal({ implementation: "effort-node", operations: ["board", "burst.create"] }, "burst.create")!, /accepts burst.create/);
  assert.equal(helperRefusal({ implementation: null, operations: null }, "burst.create"), null);
  assert.equal(helperRefusal({ implementation: null, operations: ["board"] }, "burst.create"), null);
  assert.equal(helperRefusal({ implementation: "effort-node", operations: ["board"] }, "burst.create"), null);
});
