import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";

test("installed doctor talks to the private executable without a daemon", t => {
  const root = mkdtempSync(join(tmpdir(), "effort-cli-doctor-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const installed = join(root, "installed");
  const shell = join(installed, "src", "shell");
  const engineBin = join(root, "private-bin");
  const state = join(root, "state");
  mkdirSync(shell, { recursive: true });
  mkdirSync(engineBin);
  writeFileSync(join(installed, "package.json"), '{"type":"module"}');
  writeFileSync(join(installed, "cli-artifact.json"), '{"format":1}');
  for (const file of ["engineExecutable.ts", "arguments.ts", "run.ts", "offlineDoctor.ts"])
    cpSync(new URL(file, import.meta.url), join(shell, file));
  cpSync(new URL("../../../../engine/node/src/engine/commands.json", import.meta.url), join(installed, "commands.json"));
  const entry = join(installed, "entry.mjs");
  writeFileSync(entry, [
    'import commands from "./commands.json" with { type: "json" };',
    'import { runShell } from "./src/shell/run.ts";',
    'import { withOfflineDoctor } from "./src/shell/offlineDoctor.ts";',
    'await runShell(process.argv.slice(2), commands, request => withOfflineDoctor(request, invocation => {',
    '  console.log("delegated " + invocation.command);',
    '}));',
  ].join("\n"));

  writeFileSync(join(engineBin, "rex-effort-engine"), [
    "#!/usr/bin/env node",
    'const { strict: assert } = require("node:assert");',
    'const [command, effort, flag] = process.argv.slice(2);',
    'assert.equal(command, "doctor");',
    'assert.equal(process.argv.length, flag === undefined ? 4 : 5);',
    'if (flag === "--repair") { console.log(JSON.stringify({session: effort, problems: [], repaired: effort === "healthy" ? null : "restored state.json from the last good copy"})); process.exit(0); }',
    'if (effort === "old") { console.error("Unknown engine command: doctor"); process.exit(1); }',
    'if (effort === "broken") { console.log("{}"); process.exit(0); }',
    'const problems = effort === "healthy" ? [] : ["missing session for " + effort, "stale fixture state"];',
    'console.log(JSON.stringify({session: effort, problems}));',
  ].join("\n") + "\n", { mode: 0o700 });

  const env = { HOME: root, REX_EFFORT_HOME: root, REX_EFFORT_STATE: state, PATH: engineBin + delimiter + dirname(process.execPath) };
  function cli(argv: string[], options = env) {
    const { status, stdout, stderr, error } = spawnSync(process.execPath, [entry, ...argv], { cwd: root, env: options, encoding: "utf8" });
    assert.equal(error, undefined);
    return { status, stdout, stderr };
  }
  const explicit = join(root, "chosen folder", "effort.json");
  const problems = ["missing session for " + explicit, "stale fixture state"];
  assert.deepEqual(cli(["-e", explicit, "doctor"]), { status: 1, stdout: problems.join("\n") + "\n", stderr: "" });
  assert.deepEqual(cli(["-e", explicit, "doctor", "--json"]), { status: 0, stdout: JSON.stringify({ problems }) + "\n", stderr: "" });
  assert.deepEqual(cli(["-e", "healthy", "doctor"]), { status: 0, stdout: "healthy: nothing broken\n", stderr: "" });
  assert.match(cli(["doctor", "--help"]).stdout, /usage: rex-effort doctor/i);
  assert.deepEqual(cli(["-e", "damaged", "doctor", "--repair"]), { status: 0, stdout: "restored state.json from the last good copy\n", stderr: "" });
  assert.deepEqual(cli(["-e", "healthy", "doctor", "--repair"]),
    { status: 0, stdout: "healthy: its state file is readable; nothing to repair\n", stderr: "" });
  assert.deepEqual(cli(["-e", "damaged", "doctor", "--repair", "--json"]),
    { status: 0, stdout: JSON.stringify({ repaired: "restored state.json from the last good copy", problems: [] }) + "\n", stderr: "" });
  for (const effort of ["old", "broken"]) {
    assert.deepEqual(cli(["-e", effort, "doctor"]), {
      status: 78, stdout: "", stderr: "The installed Effort engine does not support local diagnosis. Reinstall Effort.\n",
    });
  }
  const missing = cli(["doctor"], { ...env, PATH: join(root, "empty") });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Install rex-effort-engine on PATH/);
  assert.deepEqual(cli(["scorecard"]), { status: 0, stdout: "delegated scorecard\n", stderr: "" });
  assert.deepEqual(readdirSync(root).sort(), ["installed", "private-bin"],
    "offline diagnosis never creates a state directory or other owner artifacts");
});

test("source diagnosis reuses the running Node executable with a restricted PATH", t => {
  const root = mkdtempSync(join(tmpdir(), "effort-source-doctor-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = join(root, "apps", "cli");
  const shell = join(cli, "src", "shell");
  mkdirSync(shell, { recursive: true });
  mkdirSync(join(root, "bin"));
  for (const file of ["engineExecutable.ts", "offlineDoctor.ts"])
    cpSync(new URL(file, import.meta.url), join(shell, file));
  writeFileSync(join(cli, "package.json"), '{"type":"module"}');
  writeFileSync(join(root, "bin", "rex-effort-engine"), [
    "#!/usr/bin/env node",
    'if (process.argv[2] !== "doctor") process.exit(2);',
    'console.log(JSON.stringify({ session: process.argv[3], problems: [] }));',
  ].join("\n"), { mode: 0o700 });
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", [
    'import { withOfflineDoctor } from "./src/shell/offlineDoctor.ts";',
    'await withOfflineDoctor({ command: "doctor", effort: "Fixture", options: () => ({}),',
    '  withInterruption: run => run(new AbortController().signal), write: value => console.log(value.text) });',
  ].join("\n")], { encoding: "utf8", cwd: cli, env: { HOME: root, PATH: join(root, "bin") }, timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "Fixture: nothing broken\n");
});
