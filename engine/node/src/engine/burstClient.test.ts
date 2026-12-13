import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { promisify } from "node:util";

test("the CLI keeps explicit config paths local and speaks the original burst.create parameters", async (t) => {
  const dir = mkdtempSync("/tmp/effort-cli-burst-");
  const written: Record<string, unknown>[] = [];
  const server = createServer(socket => {
    socket.write('{"link":"up","engine":"typescript"}\n');
    createInterface({ input: socket }).on("line", line => {
      const request = JSON.parse(line);
      if (request.op === "ping") {
        socket.write(JSON.stringify({ id: request.id, result: {
          runtime: "typescript", protocol: { version: 1, operations: ["burst.create"] },
        } }) + "\n");
      } else {
        written.push(request.params);
        socket.write(JSON.stringify({
          id: request.id, version: 1, result: {
            phase: "queued", effort: "Example", requestId: request.params.requestId, name: "Test", queueId: "queue",
            after: "block:example", afterName: "Example",
          },
        }) + "\n");
      }
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  const code = `
    import assert from "node:assert/strict";
    import { tryHostBurst } from ${JSON.stringify(new URL("./burstClient.ts", import.meta.url).href)};
    const args = { approved: true, after: "block:example", base: "HEAD", prompt: "Task" };
    assert.equal(await tryHostBurst(args, { name: "Example", _path: ${JSON.stringify(join(dir, "Example.json"))} }), undefined);
    const cfg = { name: "Example", _path: ${JSON.stringify(join(dir, "efforts/Example.json"))} };
    process.env.REX_EFFORT_DIRECT_BURST = "1";
    assert.equal(await tryHostBurst(args, cfg), undefined, "bridge fallback cannot dispatch a second request");
    delete process.env.REX_EFFORT_DIRECT_BURST;
    const result = await tryHostBurst(args, cfg);
    assert.equal(result.phase, "queued");
  `;
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], {
    env: { HOME: dir, PATH: "/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir }, timeout: 5000,
  });
  assert.equal(written.length, 1);
  assert.deepEqual(Object.keys(written[0]!).sort(), ["after", "effort", "requestId", "task"]);
});
