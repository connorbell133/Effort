import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createClient } from "@effort/client-ts";
import { socketTransport } from "@effort/client-ts/node";
import { provisioningRead } from "./provisioningReads.ts";

test("provisioning reads keep file, ambient Rex, and unsupported project selectors on the original route", () => {
  const options = { host: "local", git_state: true };
  const selected = { command: "project-lead", effort: "Named" };
  assert.deepEqual(provisioningRead(selected, { ...options, inspect: true, project_key: "unused" }, {}),
    { op: "project.git", params: { host: "local", effort: "Named" } });
  assert.equal(provisioningRead(selected, { ...options, initialize_git: true }, {}), undefined);
  assert.equal(provisioningRead(selected, { ...options, repo: "/repo" }, {}), undefined);
  assert.equal(provisioningRead({ ...selected, effort: "" }, { ...options, repo: "/repo" }, {}), undefined);
  assert.equal(provisioningRead({ ...selected, effort: "" }, { host: "local", inspect: true, repo: "/repo", json: true }, {}), undefined);
  assert.equal(provisioningRead({ ...selected, effort: "config.json" }, options, {}), undefined);
  assert.equal(provisioningRead({ ...selected, effort: "session:ambient" }, options, {}), undefined);
  assert.equal(provisioningRead(selected, options, { REX_BLOCK: "block:caller" }), undefined);
  assert.equal(provisioningRead(selected, options, { GIT_INDEX_FILE: "/caller-index" }), undefined);
});

test("hosted project context reads match original CLI streams with Rex unavailable", { timeout: 25_000 }, async t => {
  const temp = mkdtempSync("/tmp/effort-cli-project-read-");
  const checkout = join(temp, "project"), efforts = join(temp, "efforts"), bin = join(temp, "bin");
  for (const path of [checkout, efforts, bin]) mkdirSync(path);
  writeFileSync(join(bin, "rex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  writeFileSync(join(efforts, "Named.json"), JSON.stringify({ session: "No Rex", checkout, agent_cmd: "codex" }));
  const engine = fileURLToPath(new URL("../../../bin/rex-effort-engine", import.meta.url));
  const cli = fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url));
  const env = { HOME: temp, REX_EFFORT_HOME: temp, REX_EFFORT_STATE: temp, PATH: bin + ":/usr/bin:/bin" };
  const owner = spawn(process.execPath, [engine, "serve", "--daemon"], { cwd: temp, env, stdio: "ignore" });
  const ended = once(owner, "exit");
  const path = join(temp, "serve.sock");
  const client = createClient({ connect: socketTransport(path), retryMs: 20 });
  t.after(async () => {
    try { client.stop(); owner.kill("SIGTERM"); await ended; }
    finally { rmSync(temp, { recursive: true, force: true }); }
  });
  for (let i = 0; i < 200 && !existsSync(path) && owner.exitCode === null; i++) await delay(25);
  assert.ok(existsSync(path));
  client.start();
  for (let i = 0; i < 200 && !client.ready("project.inspect"); i++) await delay(25);
  assert.equal(client.ready("project.inspect"), true);
  assert.equal(client.ready("board"), false);

  const execute = promisify(execFile);
  const from = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
  const installed = join(temp, "installed");
  await execute(process.execPath, [from("../scripts/build.mjs"),
    "--commands", from("../../../engine/node/src/engine/commands.json"),
    "--sdk", from("../../../packages/client-ts"), "--output", installed], { env, cwd: temp });
  const invoke = (entry: string, argv: string[]) =>
    execute(process.execPath, [entry, ...argv], { env, cwd: temp, timeout: 6_000 })
      .then(({ stdout, stderr }) => ({ stdout, stderr, code: 0 }), error => {
        assert.equal(error.code, 1);
        return { stdout: error.stdout as string, stderr: error.stderr as string, code: 1 };
      });
  for (const argv of [
    ["-e", "Named", "project-lead", "--inspect", "--json"],
    ["-e", "Named", "project-lead", "--provider"],
    ["-e", "Named", "project-lead", "--git-state"],
    ["project-lead", "--repo", checkout, "--inspect"],
    ["project-lead", "--repo", checkout, "--provider"],
    ["project-lead", "--repo", join(temp, "missing"), "--inspect"],
    ["-e", "Unknown", "project-lead", "--inspect", "--json"],
  ]) {
    const expected = await invoke(cli, argv);
    const actual = await invoke(join(installed, "bin", "rex-effort"), argv);
    assert.equal(expected.code, argv.includes("Unknown") || argv.includes(join(temp, "missing")) ? 1 : 0);
    assert.deepEqual(actual, expected, argv.join(" "));
  }
});
