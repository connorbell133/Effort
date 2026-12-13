import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("assemble the public CLI from declared inputs without engine or desktop source", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-cli-artifact-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../", import.meta.url));
  const commandsSource = fileURLToPath(new URL("../../../engine/node/src/engine/commands.json", import.meta.url));
  const sdk = fileURLToPath(new URL("../../../packages/client-ts", import.meta.url));
  const workspace = join(dir, "isolated");
  const staged = join(workspace, "cli");
  const output = join(workspace, "installed");
  mkdirSync(staged, { recursive: true });
  for (const part of ["bin", "src", "scripts", "package.json"]) {
    cpSync(join(cli, part), join(staged, part), { recursive: true, filter: name => !name.endsWith("node_modules") });
  }
  const commands = join(workspace, "commands.json");
  cpSync(commandsSource, commands);
  execFileSync(process.execPath, [join(staged, "scripts", "build.mjs"), "--commands", commands,
    "--sdk", sdk, "--output", output], { cwd: workspace, stdio: "pipe" });
  const entry = join(output, "bin", "rex-effort");
  const run = (...args) => execFileSync(process.execPath, [entry, ...args], { cwd: workspace, encoding: "utf8" });
  assert.equal(existsSync(join(workspace, "engine")), false);
  assert.equal(existsSync(join(workspace, "apps", "desktop")), false);
  assert.match(run("--help"), /usage: rex-effort/i);
  assert.match(run("service", "--help"), /the service block's name/);
  assert.equal(readFileSync(join(output, "src", "commands.json"), "utf8"), readFileSync(commands, "utf8"));
  const { executable, resources } = JSON.parse(readFileSync(join(output, "cli-artifact.json"), "utf8"));
  assert.equal(executable, "bin/rex-effort");
  assert.ok(resources.every(path => existsSync(join(output, path))));

  const socketProof = execFileSync(process.execPath, ["--test", "--test-name-pattern", "the public CLI uses the existing owner",
    join(cli, "src", "checkout.test.ts")], {
    cwd: workspace, encoding: "utf8", env: { ...process.env, EFFORT_TEST_CLI_ENTRY: entry },
  });
  assert.match(socketProof, /the public CLI uses the existing owner/);
});
