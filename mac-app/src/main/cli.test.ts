import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cli, connectedAppIds, which } from "./cli.ts";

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
  t.mock.property(process, "env", {
    ...process.env, HOME: home, PATH: inherited + ":", SHELL: shell,
    TEST_LOGIN_PATH: [multiline, ".", "relative", "", login].join(":"),
  });
  for (const [dir, version] of [[installed, "installed"], [inherited, "inherited"], [login, "login"]] as const)
    await writeFile(join(dir, "rex"), `#!/bin/sh\necho ${version}\n`, { mode: 0o700 });
  for (const [dir, version] of [[inherited, "inherited"], [login, "login"], [installed, "installed"]] as const) {
    assert.equal((await cli("rex", "version")).trim(), version);
    assert.deepEqual((await which(["rex"])).rex, { path: join(dir, "rex"), version });
    await rm(join(dir, "rex"));
  }
  assert.deepEqual(process.env.PATH!.split(":"), [inherited, multiline, login, installed]);
  await assert.rejects(cli("rex", "version"), /Install and open Rex/);
});
