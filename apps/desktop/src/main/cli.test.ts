import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cli, connectedAppIds, legacyDesktopConfig, legacyWorkflow, which } from "./cli.ts";

test("Open in Rex finds a connected app after an unidentified peer", () => {
  assert.deepEqual(connectedAppIds([
    { client_id: "peer", connection_state: "connected" },
    { client_id: "terminal", connection_state: "connected", info: { kind: "cli" } },
    { client_id: "asleep", connection_state: "lost", info: { kind: "app" } },
    { client_id: "mac", connection_state: "connected", info: { kind: "app" } },
  ]), ["mac"]);
});

test("desktop Run finds the current Rex installation after inherited and login PATH overrides", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "rex desktop "));
  t.after(() => rm(home, { recursive: true, force: true }));
  const installed = join(home, "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS");
  const inherited = join(home, "bin"), multiline = join(home, "two\nlines"), login = join(home, "login ");
  for (const dir of [installed, inherited, multiline, login]) await mkdir(dir, { recursive: true });
  const shell = join(home, "shell");
  await writeFile(shell, [
    "#!/bin/sh",
    "echo 'startup noise'",
    'PATH="$TEST_LOGIN_PATH" /bin/sh -c "$2"',
    "echo 'logout noise'",
  ].join("\n"), { mode: 0o700 });
  t.mock.property(process, "platform", "darwin");
  // Child processes inherit the native environment. Keep Node's process.env object.
  const fixtureEnv = {
    HOME: home, PATH: inherited + ":", SHELL: shell,
    TEST_LOGIN_PATH: [multiline, ".", "relative", "", login].join(":"),
  };
  const previous = Object.keys(fixtureEnv).map(key => [key, process.env[key]] as const);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, fixtureEnv);
  for (const [dir, version] of [[installed, "installed"], [inherited, "inherited"], [login, "login"]] as const)
    await writeFile(join(dir, "rex"), `#!/bin/sh\necho ${version}\n`, { mode: 0o700 });
  for (const [dir, version] of [[inherited, "inherited"], [login, "login"], [installed, "installed"]] as const) {
    assert.equal((await cli("rex", "version")).trim(), version);
    assert.deepEqual((await which(["rex"])).rex, { path: join(dir, "rex"), version });
    await rm(join(dir, "rex"));
  }
  assert.deepEqual(process.env.PATH!.split(":"), [inherited, multiline, login, installed]);
  assert.deepEqual((await which(["rex"])).rex, { path: null, version: null });
  await assert.rejects(cli("rex", "version"), /Install and open Rex/);
});


test("an unreadable installed mutation reply is uncertain while explicit validation failures retain their code", async t => {
  const dir = await mkdtemp(join(tmpdir(), "effort-engine-reply-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, "engine.cjs");
  const variable = "REX_EFFORT_ENGINE_ENTRY";
  const before = process.env[variable];
  process.env[variable] = entry;
  t.after(() => {
    if (before === undefined) delete process.env[variable];
    else process.env[variable] = before;
  });
  await writeFile(entry, `
    if (process.argv[3] === "burst.create") console.log("{");
    else if (process.argv[3] === "notes.append") console.log(JSON.stringify({ ok: false, code: "unknown", message: "Unrecognized reply" }));
    else console.log(JSON.stringify({ ok: false, code: "invalid_request", message: "Invalid engine operation parameters" }));
  `);
  await assert.rejects(legacyWorkflow("burst.create", { effort: "Fixture", task: "Task", requestId: "request-1" }),
    { code: "disconnected_after_dispatch", afterDispatch: true });
  await assert.rejects(legacyWorkflow("effort.init", { host: "local", session: "Fixture", requestId: "request-2" }),
    { code: "invalid_request", afterDispatch: false });
  await assert.rejects(legacyDesktopConfig("notes.append", { effort: "Fixture", text: "Note", requestId: "request-3" }),
    { code: "disconnected_after_dispatch", afterDispatch: true });
  await assert.rejects(legacyDesktopConfig("prompt.write", { effort: "Fixture", name: "prompt.md", text: "Prompt" }),
    { code: "invalid_request", afterDispatch: false });
});
