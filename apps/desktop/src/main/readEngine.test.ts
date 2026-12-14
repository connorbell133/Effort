import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { liveBlocks } from "../../../../engine/node/src/engine/readObserver.ts";
import { serveLink } from "../../../../engine/node/src/node/engineClient.ts";

test("Rex snapshot matches Python's placed, detached and blocked terminal projections", () => {
  const snap = JSON.parse(readFileSync(new URL("../../../../tests/fixtures/rex-snapshot.json", import.meta.url), "utf8"));
  assert.deepEqual(liveBlocks(snap), [
    { id: "block:a", name: "a", placed: true, folder: "Agents", state: "idle", cwd: "/w/a", ports: [3000, 5175] },
    { id: "block:b", name: "block:b", placed: false, folder: "", state: "", cwd: "", ports: [] },
    { id: "block:c", name: "Work", placed: true, folder: "", state: "blocked", cwd: "/w/c", ports: [] },
  ]);
});

test(
  "an isolated CLI shares one private read observer across clients, preserving the legacy wire behavior",
  { timeout: 15_000 },
  async (t) => {
    const dir = await mkdtemp(join("/tmp", "rex-read-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "read.sock");
    const install = join(dir, "installed");
    const cliSource = new URL("../../../../apps/cli/", import.meta.url);
    await mkdir(join(install, "bin"), { recursive: true });
    await mkdir(join(install, "src", "shell"), { recursive: true });
    for (const resource of ["bin/rex-effort-read", "src/read.ts", "src/readConnection.ts", "src/shell/engineExecutable.ts"])
      await copyFile(new URL(resource, cliSource), join(install, resource));
    await writeFile(join(install, "package.json"), '{"type":"module"}');
    await writeFile(join(install, "cli-artifact.json"), "{}");
    const exe = join(install, "bin/rex-effort-read");
    await chmod(exe, 0o700);
    const owner = new URL("../../../../engine/node/bin/rex-effort-engine", import.meta.url);
    await symlink(fileURLToPath(owner), join(dir, "rex-effort-engine"));
    const env = { ...process.env, PATH: dir, REX_EFFORT_READ_SOCKET: path, REX_SESSION: "wrong", REX_BLOCK: "wrong" };
    const cli = (...args: string[]) => promisify(execFile)(exe, args, { env, timeout: 4000 });
    await symlink(process.execPath, join(dir, "node"));
    await writeFile(
      join(dir, "rex"),
      `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (process.env.REX_BLOCK || process.env.REX_SESSION || args[0] !== "--autostart=false") process.exit(42);
if (args.includes("--all")) {
  console.log('{"link":"up"}');
  fs.writeFileSync(__dirname + "/listener", String(process.pid));
  setInterval(() => console.log('{"event":{"event":"block_closed","session":"session:test","block":"block:test"}}'), 70);
} else if (args.includes("list")) console.log('{"sessions":[]}');
else if (args.includes("-b") && args[args.indexOf("-b")+1] === "block:test") console.log('{"text":"selected screen"}');
else { console.error("missing target"); process.exit(3); }
`,
      { mode: 0o700 },
    );
    assert.match((await cli("--help")).stdout, /rex-effort-read serve/);
    const engine = spawn(exe, ["serve"], { env, stdio: "ignore" });
    const exited = once(engine, "exit");
    t.after(async () => {
      if (engine.exitCode === null && !engine.signalCode) engine.kill();
      await exited;
    });
    await waitFor(async () => {
      await access(join(dir, "listener"));
    });
    assert.deepEqual(JSON.parse((await cli("sessions")).stdout), []);
    const ping = JSON.parse((await cli("ping")).stdout);
    assert.equal(ping.pid, engine.pid);
    const client = serveLink({ start: () => connect(path), engine: "typescript-read", onEvent() {}, onState() {} });
    t.after(client.stop);
    client.start();
    await waitFor(async () => assert(client.up()));
    await assert.rejects(client.request("call", { method: "session.list" }), /unsupported read operation/);
    client.stop();
    assert.equal((await cli("capture", "block:test")).stdout, "selected screen\n");
    await assert.rejects(cli("blocks", "session:missing"), /missing target/);
    await assert.rejects(cli("capture", "--invalid"), /expected a full Rex block ID/);
    await assert.rejects(cli("serve"), /EADDRINUSE/);
    const watcher = spawn(exe, ["watch"], { env, stdio: ["ignore", "pipe", "pipe"] });
    const watched = once(watcher, "exit");
    t.after(async () => {
      watcher.kill();
      await watched;
    });
    const stream = createInterface({ input: watcher.stdout })[Symbol.asyncIterator]();
    assert.equal(JSON.parse((await stream.next()).value!).link, "up");
    assert.equal(JSON.parse((await stream.next()).value!).event.block, "block:test");
    process.kill(Number(await readFile(join(dir, "listener"), "utf8")), "SIGTERM");
    let link;
    do {
      link = JSON.parse((await stream.next()).value!).link;
    } while (!link);
    assert.equal(link, "down");
    assert.equal(JSON.parse((await stream.next()).value!).link, "up");
    assert.deepEqual(JSON.parse((await cli("ping")).stdout), ping);
    engine.kill();
    await exited;
    assert.equal((await watched)[0], 1, "watch reports a lost engine");
    await assert.rejects(cli("sessions"), /ENOENT|ECONNREFUSED/);
  },
);

async function waitFor(check: () => Promise<unknown>) {
  for (let i = 0; i < 100; i++) {
    try {
      await check();
      return;
    } catch {
      await setTimeout(30);
    }
  }
  await check();
}

test("the first ordinary CLI read starts the default TypeScript engine, and later reads reuse it", async () => {
  const dir = await mkdtemp("/tmp/rex-default-");
  const exe = fileURLToPath(new URL("../../../../bin/rex-effort-read", import.meta.url));
  const env = { ...process.env, PATH: dir, REX_EFFORT_STATE: dir };
  delete (env as NodeJS.ProcessEnv).REX_EFFORT_READ_SOCKET;
  const cli = (...args: string[]) => promisify(execFile)(exe, args, { env, timeout: 8000 });
  let pid: number | undefined;
  try {
    await symlink(process.execPath, join(dir, "node"));
    await writeFile(
      join(dir, "rex"),
      `#!${process.execPath}
if (process.argv.includes("--all")) {
  console.log('{"link":"up"}');
  setInterval(() => {}, 10000);
} else console.log('{"sessions":[]}');
`,
      { mode: 0o700 },
    );
    assert.deepEqual(JSON.parse((await cli("sessions")).stdout), []);
    pid = JSON.parse((await cli("ping")).stdout).pid;
    assert.equal(JSON.parse((await cli("ping")).stdout).pid, pid);
  } finally {
    if (pid) process.kill(pid, "SIGTERM");
    await rm(dir, { recursive: true, force: true });
  }
});
