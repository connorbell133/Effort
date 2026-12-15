import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { engineRelay } from "../main/cli.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const cli = join(root, "bin/rex-effort");
const gateway = join(root, "packages/gateway/bin/rex-effort-gateway.mjs");
const bundled = join(root, "bin/rex-effort-engine");

test("HTTP gateway startup and desktop attachment share an owner across engine layouts", { timeout: 60_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-launch-path-");
  const state = join(dir, "state");
  const socket = join(state, "serve.sock");
  const log = join(dir, "relay.log");
  const ownerPids = join(dir, "owner-pids");
  const legacy = join(dir, "legacy engine.mjs");
  const executable = join(dir, "external engine");
  const preload = join(dir, "track-owner.mjs");
  const env = {
    HOME: dir, PATH: dir + ":" + dirname(process.execPath) + ":/usr/bin:/bin", SHELL: "/bin/sh", TMPDIR: dir,
    REX_EFFORT_HOME: join(dir, "config"), REX_EFFORT_STATE: state, REX_EFFORT_HTTP_PORT: "0",
    NODE_OPTIONS: "--import=" + pathToFileURL(preload).href,
  };
  mkdirSync(state);
  writeFileSync(ownerPids, "");
  // Record detached children before readiness so failed startup tests can still stop them.
  writeFileSync(preload, `
    import children from "node:child_process";
    import { appendFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const spawn = children.spawn;
    children.spawn = (file, args, options) => {
      const child = spawn(file, args, options);
      if (options?.detached && args?.includes("--daemon") && child.pid) {
        appendFileSync(${JSON.stringify(ownerPids)}, child.pid + "\\n");
      }
      return child;
    };
    syncBuiltinESMExports();
  `);
  const rexFixture = readFileSync(join(root, "engine/node/src/engine/fixtures/provisioning-rex.cjs"), "utf8");
  writeFileSync(join(dir, "rex"), "#!" + process.execPath + "\n" + rexFixture, { mode: 0o700 });
  writeFileSync(join(dir, "sessions.json"), "[]");
  writeFileSync(legacy, `
    import { appendFileSync } from "node:fs";
    import ${JSON.stringify(bundled)};
    appendFileSync(${JSON.stringify(log)}, "node|" + process.argv.slice(2).join("|") + "\\n");
  `);
  writeFileSync(executable, [
    "#!/bin/sh",
    'printf "%s|%s|%s|%s|%s\\n" "$1" "$2" "$REX_EFFORT_ENGINE_SOCKET" "${REX_BLOCK-unset}" "${REX_SESSION-unset}" >> "$LAUNCH_TEST_LOG"',
    'exec "$LAUNCH_TEST_NODE" "$LAUNCH_TEST_ENGINE" "$@"',
  ].join("\n"), { mode: 0o700 });
  const external = { LAUNCH_TEST_LOG: log, LAUNCH_TEST_NODE: process.execPath, LAUNCH_TEST_ENGINE: bundled };

  async function ping() {
    const connection = createConnection(socket);
    connection.setTimeout(1000, () => connection.destroy(Error("Timed out waiting for the fixture engine.")));
    try {
      await once(connection, "connect", { signal: AbortSignal.timeout(1000) });
      const lines = createInterface({ input: connection, crlfDelay: Infinity });
      connection.write('{"id":1,"op":"ping"}\n');
      for await (const line of lines) {
        const reply = JSON.parse(line);
        if (reply.id === 1 && reply.result.runtime === "typescript") return Number(reply.result.pid);
      }
      throw Error("The fixture engine closed before replying.");
    } finally {
      connection.destroy();
    }
  }

  let owner: number | undefined;
  const spawnedOwners = () => readFileSync(ownerPids, "utf8").trim().split(/\s+/).filter(Boolean).map(Number);
  t.after(async () => {
    try {
      for (const pid of spawnedOwners()) {
        try { process.kill(pid, "SIGTERM"); } catch (error: any) { if (error.code !== "ESRCH") throw error; }
      }
      if (owner) await until(() => !existsSync(socket), "the fixture owner did not shut down");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  async function launch(args: string[], vars: NodeJS.ProcessEnv, use: (stderr: () => string) => Promise<void>) {
    const child = spawn(process.execPath, args, { cwd: dir, env: { ...env, ...vars }, stdio: ["ignore", "ignore", "pipe"] });
    const closed = once(child, "close");
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", text => { stderr += text; });
    try {
      await use(() => stderr);
    } catch (error) {
      throw Error(stderr || "The fixture process did not report a diagnostic.", { cause: error });
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      const kill = setTimeout(() => child.kill("SIGKILL"), 3000).unref();
      try { assert.deepEqual(await closed, [0, null], stderr); } finally { clearTimeout(kill); }
    }
  }
  async function until<T>(check: () => T | Promise<T>, message: string) {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const result = await Promise.resolve().then(check).catch(() => undefined);
      if (result) return result;
      await delay(30);
    }
    throw Error(message);
  }

  await launch([cli, "serve", "--http"], {}, async () => {
    owner = await until(ping, "HTTP did not start the bundled owner");
  });
  assert.equal(await ping(), owner);

  const legacyGateway = [gateway, "--engine", legacy];
  await launch(legacyGateway, {}, async () => {
    await until(() => readFileSync(log, "utf8").includes("node|serve|--connect"), "gateway did not run the legacy Node entry");
    assert.equal(await ping(), owner);
  });

  await launch([gateway, "--socket", socket, "--engine-executable", executable], {
    ...external, REX_BLOCK: "block:ignored", REX_SESSION: "session:ignored",
  }, async () => {
    const invoked = () => readFileSync(log, "utf8");
    await until(() => invoked().includes("serve|--connect|" + socket + "|unset|unset"), "gateway did not invoke the external relay");
    t.mock.property(process, "env", { ...env, ...external, REX_EFFORT_ENGINE_EXECUTABLE: executable });
    const relay = engineRelay();
    t.mock.restoreAll();
    const closed = once(relay, "close");
    const kill = setTimeout(() => relay.kill("SIGKILL"), 12_000).unref();
    try {
      const lines = createInterface({ input: relay.stdout, crlfDelay: Infinity });
      relay.stdin.write('{"id":1,"op":"ping"}\n');
      let reported: number | undefined;
      for await (const line of lines) {
        const reply = JSON.parse(line);
        if (reply.id === 1) {
          reported = reply.result.pid;
          break;
        }
      }
      assert.equal(reported, owner, "desktop attached to the existing owner");
    } finally {
      relay.stdin.end();
      try { assert.deepEqual(await closed, [0, null]); } finally { clearTimeout(kill); }
    }
    assert.match(invoked(), /serve\|--connect\|\|unset\|unset/);
  });
  assert.equal(await ping(), owner, "both clients exited and the original owner stayed up");

  const directCalls = readFileSync(log, "utf8").split("\n").length;
  await launch([cli, "serve", "--http"], { ...external, REX_EFFORT_ENGINE_EXECUTABLE: executable }, async () => {
    await until(() => readFileSync(log, "utf8").split("\n").length > directCalls, "HTTP did not select the ambient executable");
  });

  const otherSocket = join(dir, "remote.sock");
  const invocations = readFileSync(log, "utf8");
  for (const [args, socketEnv] of [
    [[gateway, "--socket", otherSocket], {}],
    [[gateway], { REX_EFFORT_ENGINE_SOCKET: otherSocket }],
  ] as const) {
    await launch([...args], { ...external, ...socketEnv, REX_EFFORT_ENGINE_EXECUTABLE: executable }, async stderr => {
      await until(() => stderr().includes("Effort bridge on"), "socket-only gateway did not start");
    });
    assert.equal(readFileSync(log, "utf8"), invocations, "an explicit socket takes precedence over the ambient executable");
  }
  assert.deepEqual(spawnedOwners(), [owner], "the gateway and desktop shared one owner start");
});
