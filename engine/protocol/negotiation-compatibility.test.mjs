import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const executable = fileURLToPath(new URL("../node/bin/rex-effort-engine", import.meta.url));
const { $defs: schema } = JSON.parse(readFileSync(new URL("wire-v1.schema.json", import.meta.url), "utf8"));

test("the Node owner preserves the v1 link greeting and unversioned ping exchange", t => {
  const home = mkdtempSync(join(tmpdir(), "effort-negotiation-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, "rex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });

  const owner = spawnSync(process.execPath, [executable, "serve"], {
    cwd: home,
    env: { HOME: home, REX_EFFORT_HOME: home, REX_EFFORT_STATE: home, PATH: [home, "/usr/bin", "/bin"].join(delimiter) },
    input: '{"id":1,"op":"ping"}\n',
    encoding: "utf8",
    timeout: 10_000,
  });

  assert.ifError(owner.error);
  assert.equal(owner.status, 0, owner.stderr);
  const [greeting, reply, ...rest] = owner.stdout.split("\n");
  assert.equal(greeting, '{"link":"down","engine":"typescript","version":1}');
  assert.deepEqual(JSON.parse(reply), {
    id: 1,
    result: {
      link: false,
      engine: [],
      runtime: "typescript",
      implementation: "effort-node",
      build: {}, // run from source; a packaged engine names its release and commit
      protocol: {
        version: 1,
        operations: schema.request.properties.op.enum.filter(op => op !== "hosts.connections.edit" && op !== "hosts.connections.lookup"),
        traceContext: "w3c",
        boardBlockStatus: true,
        upkeepFinishedOnly: true,
        sendRefusals: true,
        audiences: ["app"],
      },
      pid: owner.pid,
    },
  });
  assert.deepEqual(rest, [""]);
});
