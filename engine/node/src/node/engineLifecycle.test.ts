import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ownerPath } from "./engineLifecycle.ts";

const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
const api = new URL("./engineLifecycle.ts", import.meta.url).href;
const core = new URL("../engine/core.ts", import.meta.url).href;
const run = promisify(execFile);

test("Mac owners resolve the managed Rex installation without overriding the caller's PATH", () => {
  const home = "/Users/Fixture";
  const managed = join(home, "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS");
  const caller = "/my/bin:/usr/bin:/bin";
  assert.equal(ownerPath(caller, "darwin", home), caller + ":" + managed);
  assert.equal(ownerPath(managed + ":" + caller, "darwin", home), managed + ":" + caller);
  assert.equal(ownerPath(undefined, "darwin", home), "/usr/bin:/bin:" + managed);
  assert.equal(ownerPath(caller, "linux", home), caller);
  assert.equal(ownerPath(undefined, "linux", home), undefined);
});

async function until(predicate: () => boolean, ms = 10_000) {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await delay(25);
  }
  throw Error("The fixture did not reach its expected state");
}

test("private relays race through stale socket recovery and keep one daemon without Rex", { timeout: 25_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-engine-start-");
  const socketPath = join(dir, "serve.sock");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/bin:/bin" };
  const children: ChildProcess[] = [];
  let owner: number | undefined;
  t.after(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    if (owner) {
      process.kill(owner, "SIGTERM");
      await until(() => !existsSync(socketPath));
    }
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, "rex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const log = join(dir, "serve.log");

  const checkModes = `
    import assert from "node:assert/strict";
    import { ensureEngineSocket } from ${JSON.stringify(api)};
    import { acquireLock, serveLockPath } from ${JSON.stringify(core)};
    assert.equal(await ensureEngineSocket({mode:"offline",target:"local"}), undefined);
    assert.equal(await ensureEngineSocket({mode:"start-if-needed",target:"remote"}), undefined);
    assert.equal(await ensureEngineSocket({mode:"connect-only",target:"local"}), undefined);
    const unlock = await acquireLock(serveLockPath);
    try {
      await assert.rejects(ensureEngineSocket({mode:"start-if-needed",target:"local",timeoutMs:200}), /did not become ready/);
    } finally { unlock(); }
  `;
  await run(process.execPath, ["--input-type=module", "-e", checkModes], { env, timeout: 5_000 });
  await assert.rejects(run(process.execPath, [entry, "serve", "--connect-only"], { env, timeout: 5_000 }), /No local Effort engine/);
  assert.equal(existsSync(socketPath), false);
  assert.equal(existsSync(log), false, "no start while offline, remote, connecting only, or while an owner holds its lease");

  const stale = spawn(process.execPath, ["-e", `
    require("node:net").createServer().listen(process.argv[1], () => console.log("ready"));
  `, socketPath], { env, stdio: ["ignore", "pipe", "ignore"] });
  children.push(stale);
  await once(stale.stdout!, "data", { signal: AbortSignal.timeout(5000) });
  const exited = once(stale, "exit");
  stale.kill("SIGKILL");
  await exited;
  assert.ok(existsSync(socketPath), "the previous listener left a socket behind");

  async function relay(id: number) {
    const child = spawn(process.execPath, [entry, "serve", "--connect"], { env, stdio: ["pipe", "pipe", "inherit"] });
    children.push(child);
    const lines = createInterface({ input: child.stdout! });
    const stop = setTimeout(() => child.kill("SIGKILL"), 12_000).unref();
    try {
      child.stdin!.write(JSON.stringify({ id, op: "ping" }) + "\n");
      for await (const line of lines) {
        const message = JSON.parse(line);
        if (message.id !== id) continue;
        assert.equal(message.result.runtime, "typescript");
        assert.equal(message.result.link, false);
        assert.ok(Number.isInteger(message.result.pid) && message.result.pid > 1);
        owner ??= message.result.pid;
        const closed = once(child, "exit");
        child.stdin!.end();
        assert.deepEqual(await closed, [0, null]);
        return message.result.pid;
      }
      throw Error("No reply from the private relay");
    } finally {
      clearTimeout(stop);
      lines.close();
    }
  }
  const [a, b] = await Promise.all([relay(101), relay(102)]);
  assert.equal(a, b, "both cold clients used the same daemon");
  assert.equal(await relay(103), a, "disconnecting all launchers left the daemon available");
});

test("local start refuses an incompatible listener without spawning a second service", { timeout: 10_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-engine-incompatible-");
  const socket = join(dir, "serve.sock");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: "/usr/bin:/bin" };
  const legacy = createServer(peer => {
    const lines = createInterface({ input: peer });
    lines.once("line", line => {
      const { id } = JSON.parse(line);
      peer.write(JSON.stringify({ id, result: { runtime: "legacy" } }) + "\n");
    });
  });
  legacy.listen(socket);
  await once(legacy, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => legacy.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(run(process.execPath, [entry, "serve", "--connect"], { env, timeout: 5_000 }),
    { code: 78, stderr: /legacy rex-effort service owns the socket/ });
  assert.equal(existsSync(join(dir, "serve.log")), false);
});

test("a listener that never answers is reported as stuck, not as another version", { timeout: 15_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-engine-silent-");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: "/usr/bin:/bin" };
  const silent = createServer(peer => { peer.resume(); peer.on("error", () => {}); });
  silent.listen(join(dir, "serve.sock"));
  await once(silent, "listening");
  t.after(() => {
    silent.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(run(process.execPath, [entry, "serve", "--connect"], { env, timeout: 12_000 }),
    { code: 75, stderr: /did not identify itself/ });
});

test("a listener that closes before it answers is a failed start, not another version", { timeout: 10_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-engine-closing-"); // a socket path has room for about 100 characters
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: "/usr/bin:/bin" };
  const closing = createServer(peer => { peer.once("data", () => peer.end()); peer.on("error", () => {}); });
  closing.listen(join(dir, "serve.sock"));
  await once(closing, "listening");
  t.after(() => {
    closing.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(run(process.execPath, [entry, "serve", "--connect-only"], { env, timeout: 5_000 }),
    { code: 1, stderr: /closed during startup/ });
});

/** A holder of serve.lock that never listens, as an owner from an older build left after SIGTERM. */
async function holdLease(dir: string, script: string, args: string[], env: NodeJS.ProcessEnv) {
  const holder = spawn(process.execPath, [script, ...args], { env, stdio: ["ignore", "pipe", "inherit"] });
  await once(holder.stdout!, "data", { signal: AbortSignal.timeout(5000) });
  return holder;
}
const leaseHolder = (lock: string) => `
  const { openSync } = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const fd = openSync(${JSON.stringify(lock)}, "a+");
  const locked = spawnSync("/usr/bin/perl", ["-e", 'open(my $f,"<&=3") or die; flock($f,6) or exit 42'], { stdio: ["ignore", "ignore", "inherit", fd] });
  if (locked.status !== 0) process.exit(1);
  process.on("SIGTERM", () => {}); // stuck: SIGTERM does not end it
  console.log("held");
  setInterval(() => {}, 1000);
`;

test("a relay stops an engine owner that holds the lease without a socket, then starts one", { timeout: 25_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-engine-stuck-");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/sbin:/usr/bin:/bin" };
  const socketPath = join(dir, "serve.sock");
  mkdirSync(join(dir, "old", "bin"), { recursive: true });
  const script = join(dir, "old", "bin", "rex-effort-engine");
  writeFileSync(script, leaseHolder(join(dir, "serve.lock")));
  writeFileSync(join(dir, "rex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const holder = await holdLease(dir, script, ["serve", "--daemon"], env);
  let owner: number | undefined;
  t.after(async () => {
    if (holder.exitCode === null && holder.signalCode === null) holder.kill("SIGKILL");
    if (owner) {
      process.kill(owner, "SIGTERM");
      await until(() => !existsSync(socketPath));
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const exited = once(holder, "exit");
  const child = spawn(process.execPath, [entry, "serve", "--connect"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr!.on("data", chunk => (stderr += chunk));
  const lines = createInterface({ input: child.stdout! });
  child.stdin!.write(JSON.stringify({ id: 1, op: "ping" }) + "\n");
  for await (const line of lines) {
    const message = JSON.parse(line);
    if (message.id !== 1) continue;
    owner = message.result.pid;
    break;
  }
  child.stdin!.end();
  await once(child, "exit");
  assert.ok(owner && owner !== holder.pid, "a new owner answered");
  assert.deepEqual(await exited, [null, "SIGKILL"], "the stuck holder ignored SIGTERM and was killed");
  assert.match(stderr, new RegExp(`stopping engine pid ${holder.pid}`));
  const record = JSON.parse(readFileSync(join(dir, "serve.lock"), "utf8"));
  assert.deepEqual([record.pid, record.phase], [owner, "listening"], "the new owner records itself in its lease");
});

test("a relay reports a lease held by a process that is not an engine owner and leaves it running", { timeout: 20_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-engine-foreign-lock-");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: "/usr/sbin:/usr/bin:/bin" };
  const script = join(dir, "holder.cjs");
  writeFileSync(script, leaseHolder(join(dir, "serve.lock")));
  const holder = await holdLease(dir, script, [], env);
  t.after(() => {
    holder.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(run(process.execPath, [entry, "serve", "--connect"], { env, timeout: 15_000 }),
    (error: any) => error.code === 75 && new RegExp(`will not stop pid ${holder.pid}`).test(error.stderr));
  assert.equal(holder.exitCode, null, "the holder is still running");
  assert.equal(existsSync(join(dir, "serve.log")), false, "no second owner was started");
});
