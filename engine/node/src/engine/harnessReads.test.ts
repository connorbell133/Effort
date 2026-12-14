import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { codexHarness } from "../adapters/harness/codex.ts";
import { createCodexLive } from "../adapters/harness/codexLive.ts";
import { discoverHarness, discoverOffline } from "./harnessReads.ts";

test("host discovery uses the requested block, respects the Board hint and distinguishes shells", async () => {
  const request = { version: 1, id: 3, op: "harness.models", params: { block: "block:b" } } as const;
  const shell = async (block: string) => {
    assert.equal(block, "block:b");
    return { foreground: { argv0: "sh" }, child: { argv0: "opencode" } };
  };
  assert.equal(await discoverHarness(request, shell), null);
  assert.deepEqual(await discoverHarness({ ...request, op: "harness.commands" }, shell), []);
  const picker = { harness: "opencode", models: [], efforts: [], fast: false, current: { model: null, effort: null, fast: null } };
  assert.deepEqual(await discoverHarness({ ...request, params: { ...request.params, harness: "opencode" } }, shell), picker);
  assert.deepEqual(await discoverHarness(request, async () => ({ child: { argv0: "opencode" } })), picker);
});

test("the private helper only accepts validated discovery requests", async () => {
  await assert.rejects(discoverOffline(["portfolio", "{}"]), /Expected a harness read/);
  for (const params of [{ block: "--help" }, { block: "block:b", cwd: "/tmp" }, { block: "block:b", pid: 42 }])
    await assert.rejects(discoverOffline(["harness.commands", JSON.stringify(params)]), /Invalid engine operation parameters/);
});

test("the installed entry reads a profile without Rex and discovers a project command through Rex", async t => {
  const home = await mkdtemp(join(tmpdir(), "effort-discovery-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
  const read = async (op: string, params: object) => {
    const { stdout } = await promisify(execFile)(process.execPath, [entry, "harness-read", op, JSON.stringify(params)], {
      env: { ...process.env, HOME: home, PATH: home, REX_EFFORT_STATE: join(home, "state") }, timeout: 12_000,
    });
    return JSON.parse(stdout);
  };
  const models = await read("harness.profileModels", { kind: "claude" });
  assert.ok(Array.isArray(models));
  assert.ok(models.some((m: { id: string }) => m.id === "opus"));
  const catalog = await read("harness.catalog", { kind: "claude" });
  assert.deepEqual(catalog.models, models);
  assert.ok(catalog.efforts.includes("high"));
  assert.deepEqual(await read("harness.profileModels", { kind: "opencode" }), []);
  assert.deepEqual(await read("harness.catalog", { kind: "opencode" }), { models: [], efforts: [] });
  const cwd = join(home, "project");
  await mkdir(join(cwd, ".claude/commands"), { recursive: true });
  await writeFile(join(cwd, ".claude/commands/fixture.md"), "---\ndescription: Project command\n---\n");
  await writeFile(join(home, "rex"), `#!/bin/sh
[ "$*" = "block call -s block:b -b block:b process {}" ] || exit 1
echo '${JSON.stringify({ child: { argv0: "claude", cwd } })}'
`, { mode: 0o755 });
  const commands = await read("harness.commands", { block: "block:b" });
  assert.ok(commands.some((c: { name: string; source: string }) => c.name === "fixture" && c.source === "project"));
  const picker = await read("harness.models", { block: "block:b" });
  assert.equal(picker.harness, "claude");
  assert.ok(picker.models.length > 0);
});

test("catalog reads never claim the live approval subscription", async () => {
  const watches: string[] = [];
  const harness = codexHarness({
    ...createCodexLive(async () => null),
    models: async () => ({ models: [], efforts: [], current: { model: "demo", effort: null, fast: null } }),
    watch: async (_home, id) => { watches.push(id); return true; },
  });
  const picker = await harness.models!({ home: "/home", cwd: "/home", args: "" }, null, "example");
  assert.equal(picker?.channel?.send, "server");
  assert.deepEqual(watches, []);
  await harness.server!.live("/home", "example");
  assert.deepEqual(watches, ["example"]);
});
