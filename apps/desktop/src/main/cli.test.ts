import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { setAppPath } from "./appPath.ts";
import { cli, connectedAppIds, engineRelay, installedEngineInvocation, legacyDesktopConfig, legacyWorkflow, which } from "./cli.ts";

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

test("the desktop launcher selects packaged and checkout Node, a legacy entry, and a separate executable", async t => {
  const dir = await mkdtemp(join(tmpdir(), "effort desktop launcher "));
  t.after(() => { setAppPath(undefined); return rm(dir, { recursive: true, force: true }); });
  const bin = join(dir, "bin");
  await mkdir(bin);
  const bundled = join(bin, "rex-effort-engine");
  const legacy = join(dir, "old engine.cjs");
  const independent = join(bin, "separate engine");
  const nodeScript = 'console.log(JSON.stringify([...process.argv.slice(2), process.env.ELECTRON_RUN_AS_NODE]));';
  await writeFile(bundled, nodeScript);
  await writeFile(legacy, nodeScript);
  await writeFile(independent, '#!/bin/sh\nprintf "%s\\n" "$@" "${ELECTRON_RUN_AS_NODE-unset}"\n', { mode: 0o700 });
  t.mock.property(process, "env", { PATH: bin });
  t.mock.property(process, "versions", { ...process.versions, electron: "45.0.0" });

  async function runRelay() {
    const child = engineRelay();
    const closed = once(child, "close", { signal: AbortSignal.timeout(5000) });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stdin.end();
    try {
      assert.deepEqual(await closed, [0, null]);
      return stdout.trim();
    } finally {
      if (child.exitCode === null) child.kill();
    }
  }

  for (const app of [join(dir, "app"), join(dir, "apps/desktop")]) {
    setAppPath(app);
    assert.deepEqual(JSON.parse(await runRelay()), ["serve", "--connect", "1"]);
    assert.equal(installedEngineInvocation(["desktop-diagnostics", "test build"]).args[0], bundled);
  }
  process.env.REX_EFFORT_ENGINE_ENTRY = legacy;
  assert.deepEqual(JSON.parse(await runRelay()), ["serve", "--connect", "1"]);
  assert.equal(installedEngineInvocation(["desktop-transcript"]).args[0], legacy);

  process.env.REX_EFFORT_ENGINE_EXECUTABLE = independent;
  assert.equal(await runRelay(), "serve\n--connect\nunset");
  assert.deepEqual(installedEngineInvocation(["desktop-transcript"]), {
    file: independent, args: ["desktop-transcript"], env: process.env,
  });

  delete process.env.REX_EFFORT_ENGINE_EXECUTABLE;
  delete process.env.REX_EFFORT_ENGINE_ENTRY;
  setAppPath(join(dir, "standalone", "resources", "app"));
  const pathEngine = installedEngineInvocation(["desktop-transcript"]);
  assert.equal(pathEngine.file, "rex-effort-engine");
  assert.deepEqual(pathEngine.args, ["desktop-transcript"]);
  assert.equal(pathEngine.env.ELECTRON_RUN_AS_NODE, undefined);
});

test("early desktop diagnostics finds the selected executable on login PATH within the request budget", async t => {
  const dir = await mkdtemp(join(tmpdir(), "effort diagnostics "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const shell = join(dir, "shell");
  await writeFile(shell, '#!/bin/sh\nsleep 0.3\nPATH="$TEST_LOGIN_PATH" /bin/sh -c "$2"\n', { mode: 0o700 });
  await writeFile(join(dir, "login-engine"), "#!" + process.execPath + "\n" + `
    const { createInterface } = require("node:readline");
    createInterface({ input: process.stdin }).on("line", line => {
      const { id, op } = JSON.parse(line);
      console.log(JSON.stringify({ id, result: [op, ...process.argv.slice(2)] }));
    });
  `, { mode: 0o700 });
  const diagnostics = new URL("./desktopDiagnostics.ts", import.meta.url);
  const script = `
    import assert from "node:assert/strict";
    import { desktopDiagnostics } from ${JSON.stringify(diagnostics.href)};
    const generation = Symbol();
    const worker = desktopDiagnostics("fixture", async () => ({
      host: "local", generation, version: 0, implementation: null, operations: [], legacyHelperAvailable: true,
      assertCurrent() {}, onDisconnect() { return () => {}; },
      async request() { throw Error("Expected the installed compatibility path."); },
    }));
    try {
      await assert.rejects(worker.request("incident.read", undefined, 20), /timed out/);
      assert.deepEqual(await worker.request("incident.read"), ["incident.read", "desktop-diagnostics", "fixture"]);
    } finally { await worker.stop(); }
  `;
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { timeout: 12_000, env: {
    HOME: dir, PATH: "/usr/bin:/bin", SHELL: shell, TEST_LOGIN_PATH: dir, REX_EFFORT_ENGINE_EXECUTABLE: "login-engine",
  } });
});
