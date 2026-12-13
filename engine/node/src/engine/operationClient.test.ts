import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { promisify } from "node:util";

test("standalone command fallback is possible before dispatch and impossible after an unanswered write", async (t) => {
  const dir = mkdtempSync("/tmp/effort-workflow-client-");
  let allowed = false;
  const operations: string[] = [];
  const server = createServer(socket => {
    socket.write('{"link":"up","engine":"typescript"}\n');
    createInterface({ input: socket }).on("line", line => {
      const request = JSON.parse(line);
      if (request.op === "ping") {
        socket.write(JSON.stringify({ id: request.id, result: {
          runtime: "typescript", protocol: { version: 1, operations: allowed ? ["poll"] : [] },
        } }) + "\n");
        allowed = true;
      } else {
        operations.push(request.op);
        socket.destroy();
      }
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const command = `
    import assert from 'node:assert/strict';
    import { requestLocalOperation } from ${JSON.stringify(new URL("./operationClient.ts", import.meta.url).href)};
    const cfg = { name: 'Demo', _path: ${JSON.stringify(join(dir, "efforts/Demo.json"))} };
    process.env.REX_EFFORT_DIRECT_ENGINE = '1';
    assert.equal(await requestLocalOperation(cfg, 'poll', { effort: 'Demo' }), undefined);
    delete process.env.REX_EFFORT_DIRECT_ENGINE;
    assert.equal(await requestLocalOperation({ ...cfg, _path: '/other/Demo.json' }, 'poll', { effort: 'Demo' }), undefined);
    assert.equal(await requestLocalOperation(cfg, 'poll', { effort: 'Another' }), undefined);
    assert.equal(await requestLocalOperation(cfg, 'poll', { effort: 'Demo' }), undefined);
    await assert.rejects(requestLocalOperation(cfg, 'poll', { effort: 'Demo' }), {
      code: 'disconnected_after_dispatch', afterDispatch: true,
    });
  `;
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", command], {
    env: { HOME: dir, PATH: "/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir }, timeout: 5000,
  });
  assert.deepEqual(operations, ["poll"]);
});
