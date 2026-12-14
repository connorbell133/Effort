import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createClient } from "@effort/client-ts";
import { socketTransport } from "@effort/client-ts/node";
import { configurationRead } from "./configurationReads.ts";

test("configuration inspection selects only scopes and formats supported by the published owner", () => {
  const settings = { command: "settings", effort: "Named" };
  assert.deepEqual(configurationRead(settings, { json: true, filter: "agent", problems: true }, { REX_BLOCK: "block:ambient" }), {
    op: "settings", params: { effort: "Named" }, format: { json: true, filter: "agent", problems: true },
  });
  assert.equal(configurationRead({ ...settings, effort: "" }, {}, {})?.op, "settings.global");
  assert.equal(configurationRead({ ...settings, effort: "" }, {}, { REX_SESSION: "session:ambient" }), undefined);
  assert.equal(configurationRead({ ...settings, effort: "" }, { glob: true }, { REX_SESSION: "session:ambient" })?.op, "settings.global");
  assert.equal(configurationRead(settings, {}, { REX_EFFORT_DIRECT_ENGINE: "1" }), undefined);
  for (const effort of ["/some/effort.json", "effort.json", "block:ambient", "session:ambient"])
    assert.equal(configurationRead({ ...settings, effort }, {}, {}), undefined);

  const profiles = { ...settings, command: "profiles" };
  assert.deepEqual(configurationRead(profiles, { json: true }, {}), { op: "profiles", params: { effort: "Named" } });
  assert.equal(configurationRead(profiles, {}, {}), undefined);
  assert.equal(configurationRead({ ...profiles, effort: "" }, { json: true }, {}), undefined);
  const prompt = { ...settings, command: "prompt" };
  assert.deepEqual(configurationRead(prompt, { name: "ui.md", json: true }, {}), {
    op: "prompt.read", params: { effort: "Named", name: "ui.md" }, json: true,
  });
  for (const options of [{ name: "/tmp/ui.md" }, { name: "plain.txt" }, { name: "ui.md", text: "" }, { name: "ui.md", unset: true }])
    assert.equal(configurationRead(prompt, options, {}), undefined);
});

test("installed settings, profiles and prompt inspection match the original CLI with Rex offline", { timeout: 30_000 }, async t => {
  const temp = mkdtempSync("/tmp/effort-cli-config-read-");
  const home = join(temp, "home"), state = join(temp, "state"), bin = join(temp, "bin"), stopped = join(temp, "stopped");
  for (const path of [join(home, "efforts"), join(home, "prompts"), state, bin, stopped]) mkdirSync(path, { recursive: true });
  writeFileSync(join(bin, "rex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  writeFileSync(join(home, "efforts", "Named.json"), JSON.stringify({
    session: "No Rex", agent_cmd: "codex", merge_ready: ["fixture-missing-check"],
    burst: { profiles: { fixture: { agent: "codex", prompt: "fixture.md" } } },
  }));
  const prompt = "First line.\n\n  Keep whitespace.\n";
  writeFileSync(join(home, "prompts", "fixture.md"), prompt);
  const from = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
  const engine = from("../../../bin/rex-effort-engine");
  const bootstrap = join(temp, "bootstrap");
  writeFileSync(join(bin, "rex-effort-engine"), `#!${process.execPath}
    const { writeFileSync } = require("node:fs");
    const args = process.argv.slice(2);
    if (args[0] === "serve") writeFileSync(${JSON.stringify(bootstrap)}, "started");
    process.execve(process.execPath, [process.execPath, ${JSON.stringify(engine)}, ...args], process.env);
  `, { mode: 0o700 });
  const env = { HOME: temp, REX_EFFORT_HOME: home, REX_EFFORT_STATE: state, PATH: bin + delimiter + "/usr/bin:/bin" };
  const original = from("../../../bin/rex-effort");
  const owner = spawn(process.execPath, [engine, "serve", "--daemon"], { cwd: temp, env, stdio: "ignore" });
  const ended = once(owner, "exit");
  const path = join(state, "serve.sock");
  const client = createClient({ connect: socketTransport(path), retryMs: 20 });
  t.after(async () => {
    try { client.stop(); owner.kill("SIGTERM"); await ended; }
    finally { rmSync(temp, { recursive: true, force: true }); }
  });
  for (let i = 0; i < 200 && !existsSync(path) && owner.exitCode === null; i++) await delay(25);
  assert.ok(existsSync(path));
  client.start();
  for (let i = 0; i < 200 && !client.ready("settings.global"); i++) await delay(25);
  assert.equal(client.ready("settings.global"), true);
  assert.equal(client.ready("board"), false, "the Rex link stays offline");

  const execute = promisify(execFile);
  const installed = join(temp, "installed");
  await execute(process.execPath, [from("../scripts/build.mjs"),
    "--commands", from("../../../engine/node/src/engine/commands.json"),
    "--sdk", from("../../../packages/client-ts"), "--output", installed], { env, cwd: temp });
  const entry = join(installed, "bin", "rex-effort");
  const invoke = (file: string, args: string[], overrides: Record<string, string> = {}) =>
    execute(process.execPath, [file, ...args], { env: { ...env, ...overrides }, cwd: temp, timeout: 5_000 });
  const metrics = join(state, "command-outcomes");
  const global = join(home, "burst.json");
  const cases = [
    ["settings", "--json"],
    ["-e", "Named", "settings", "--global", "agent_cmd"],
    ["-e", "Named", "settings", "merge_ready", "--problems"],
    ["-e", "Named", "settings", "agent_cmd", "--json"],
    ["-e", "Named", "settings", "no-matching-key"],
    ["-e", "Named", "profiles", "--json"],
    ["-e", "Named", "prompt", "fixture.md", "--json"],
    ["-e", "Named", "prompt", "fixture.md"],
  ];
  const outputs = [];
  for (const args of cases) outputs.push(await invoke(entry, args));
  assert.equal(existsSync(global), false, "the installed reads never initialize local configuration");
  assert.equal(existsSync(metrics), false);
  assert.match(outputs[2]!.stdout, /no check named fixture-missing-check/);
  assert.ok(JSON.parse(outputs[5]!.stdout).some((row: { name: string }) => row.name === "fixture"));
  assert.deepEqual(outputs[7], { stdout: prompt, stderr: "" });
  for (const [index, args] of cases.entries())
    assert.deepEqual(outputs[index], await invoke(original, args, { REX_EFFORT_DIRECT_ENGINE: "1" }), args.join(" "));

  const outcomes = readdirSync(metrics).flatMap(file => readFileSync(join(metrics, file), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)));
  assert.deepEqual(outcomes.map(({ command, outcome }) => [command, outcome]), [
    ...Array.from({ length: 5 }, () => ["settings", "succeeded"]), ["profiles", "succeeded"], ["prompt", "succeeded"], ["prompt", "succeeded"],
  ], "the original CLI still records the same command outcomes");

  assert.deepEqual(await invoke(entry, ["settings", "--global", "--json"], { REX_EFFORT_STATE: stopped }), outputs[0]);
  assert.equal(existsSync(bootstrap), false, "inspection does not start a daemon");
  for (const args of [["-e", "Named", "profiles"], ["-e", join(home, "efforts", "Named.json"), "settings"]]) {
    assert.deepEqual(await invoke(entry, args), await invoke(original, args, { REX_EFFORT_DIRECT_ENGINE: "1" }));
  }
  for (const executable of [entry, original])
    await assert.rejects(invoke(executable, ["-e", "Named", "prompt", join(home, "prompts", "fixture.md")]),
      { code: 1, stdout: "", stderr: /not a file name .* refused/ });
  const edit = (flag: string, ...text: string[]) => invoke(entry, ["-e", "Named", "prompt", "ui.md", flag, ...text]);
  await edit("--set", "edited");
  assert.equal(readFileSync(join(home, "prompts", "ui.md"), "utf8"), "edited\n");
  await edit("--unset");
  assert.equal(existsSync(join(home, "prompts", "ui.md")), false);
});
