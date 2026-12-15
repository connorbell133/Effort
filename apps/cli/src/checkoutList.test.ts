import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("installed checkouts match the original hosted table and JSON without a private import", { timeout: 20_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-cli-checkouts-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
  const installed = join(dir, "installed");
  const execute = promisify(execFile);
  await execute(process.execPath, [source("../scripts/build.mjs"), "--commands", source("../../../engine/node/src/engine/commands.json"),
    "--sdk", source("../../../packages/client-ts"), "--output", installed], { cwd: dir });
  mkdirSync(join(dir, "efforts"));
  writeFileSync(join(dir, "efforts", "Fixture.json"), JSON.stringify({ session: "Fixture" }));
  writeFileSync(join(dir, "rex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/bin:/bin" };
  const checkout = {
    main: dir + "/repo", branch: null, head: null, base: null, base_commit: null, parent: null, made_by: null,
    writer: null, helpers: [], writers: 0, blocks: [], changes: null, pr: null, orphan: false, missing: false,
  };
  let rows: unknown = [
    { ...checkout, path: dir + "/repo", kind: "main", branch: "main", changes: 0, writers: 2, areas: { A: ["lib"], B: ["src"] },
      helpers: ["Check"], queued: ["Next"],
      merged_forks: [{ name: "Check", branch: "check", into: "main", commit: "abc123", at: "2026-01-01T00:00:00Z", files: 1 }] },
    { ...checkout, path: "/other", kind: "worktree", base: "main", changes: 3, writers: 2, overlap: true,
      collisions: [{ path: "src/main.ts", blocks: ["A", "B"] }], outside: [{ path: "README.md", block: "A", owns: ["src"] }],
      pr: { repo: "example/repo", n: 17, url: "https://example.invalid/17", state: "OPEN" }, fork: "edit", orphan: true },
    { ...checkout, path: dir + "/missing", kind: "folder", missing: true },
  ];
  const calls: string[] = [];
  const server = createServer(socket => {
    const write = (message: object) => socket.write(JSON.stringify(message) + "\n");
    write({ link: "up", engine: "typescript", version: 1 });
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      const reply = (result: unknown) => write({ version: 1, id, result });
      if (op === "ping") return write({ id, result: { runtime: "typescript", protocol: { version: 1, operations: ["caller.resolve", "checkout.list"] } } });
      assert.equal(params.effort, "Fixture");
      calls.push(op);
      if (op === "caller.resolve") return reply({ effort: "Fixture" });
      assert.equal(op, "checkout.list");
      reply(rows);
    });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const invoke = (entry: string, args: string[]) => execute(process.execPath, [entry, "-e", "Fixture", "checkouts", ...args],
    { cwd: dir, env, timeout: 5000 });
  const entry = join(installed, "bin", "rex-effort");
  for (const args of [[], ["--json"]]) {
    const expected = await invoke(source("../../../bin/rex-effort"), args);
    if (args.length) assert.deepEqual(JSON.parse(expected.stdout), rows);
    else assert.match(expected.stdout, /writers A \(lib\), B \(src\); helpers Check[\s\S]*TWO WRITERS/);
    calls.length = 0;
    assert.deepEqual(await invoke(entry, args), expected);
    assert.deepEqual(calls, ["caller.resolve", "checkout.list"]);
  }
  rows = [];
  assert.deepEqual(await invoke(entry, []), { stdout: "", stderr: "" });
  rows = [{ path: "/partial" }];
  await assert.rejects(invoke(entry, ["--json"]), { code: 1, stdout: "", stderr: "The engine returned an invalid result for checkout.list.\n" });
});
