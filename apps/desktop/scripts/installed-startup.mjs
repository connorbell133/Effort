import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { artifactEvidence, readInstalledArtifacts } from "./installed-artifact-manifest.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const daemonArgs = ["serve", "--daemon"];
const ownerProfile = "installed-startup-owner";
const readProcessFile = (pid, name) => readFileSync(`/proc/${pid}/${name}`, "utf8");

function traced(fixture, name, args, env = fixture.env) {
  // Keep the client as our direct child even when the traced process starts a detached daemon.
  const child = spawn("/usr/bin/strace", ["-D", "-qq", "-ff", "-s", "4096", "-e", "trace=execve,execveat",
    "-o", join(fixture.dir, "exec-" + name), process.execPath, ...args], { cwd: fixture.dir, env });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  child.stdin.on("error", () => {});
  const done = new Promise(resolve => {
    child.once("error", error => resolve({ code: null, signal: null, stderr: error.message }));
    child.once("exit", (code, signal) => resolve({ code, signal, stderr }));
  });
  const run = { child, done };
  fixture.children.push(run);
  return run;
}

function traces(fixture) {
  return readdirSync(fixture.dir).flatMap(file => {
    const match = /^exec-(.+)\.(\d+)$/.exec(file);
    return match ? [{ file, name: match[1], pid: Number(match[2]) }] : [];
  });
}

function ownerStarts(fixture, engine) {
  const command = [engine, ...daemonArgs].map(arg => JSON.stringify(arg)).join(", ");
  return traces(fixture).flatMap(({ file, name, pid }) =>
    readFileSync(join(fixture.dir, file), "utf8").split("\n")
      .filter(line => /^execve(?:at)?\(/.test(line) && line.includes(command) && / = 0$/.test(line))
      .map(() => ({ name, pid })));
}

function isFixtureProcess(fixture, pid) {
  try {
    return readProcessFile(pid, "environ").split("\0").includes("REX_EFFORT_STATE=" + fixture.dir);
  } catch (error) {
    if (["ENOENT", "ESRCH", "EACCES"].includes(error.code)) return false;
    throw error;
  }
}

async function withFixture(engine, check) {
  const dir = mkdtempSync(join(tmpdir(), "effort-startup-"));
  const socket = join(dir, "serve.sock");
  const bin = join(dir, "bin");
  const config = join(dir, "owner");
  const env = {
    HOME: dir, REX_EFFORT_STATE: dir, REX_EFFORT_HOME: config, TMPDIR: dir, SHELL: "/bin/sh",
    PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
  };
  const fixture = { dir, socket, env, children: [] };
  try {
    mkdirSync(bin);
    mkdirSync(config);
    writeFileSync(join(config, "burst.json"), JSON.stringify({ default: ownerProfile }));
    writeFileSync(join(bin, "rex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    assert.equal(existsSync(socket), false, "startup fixture has no owner socket");
    return await check(fixture);
  } finally {
    const live = () => traces(fixture).filter(({ pid }) => isFixtureProcess(fixture, pid));
    const signal = (name, processes) => {
      for (const { pid } of processes) {
        if (!isFixtureProcess(fixture, pid)) continue;
        try { process.kill(pid, name); } catch (error) { if (error.code !== "ESRCH") throw error; }
      }
    };
    const startingOwners = () => ownerStarts(fixture, engine).filter(({ pid }) => isFixtureProcess(fixture, pid));
    signal("SIGTERM", startingOwners());
    for (const { child } of fixture.children) child.stdin.end();
    const force = setTimeout(() => {
      signal("SIGKILL", live());
      for (const { child } of fixture.children) child.kill("SIGKILL");
    }, 2_000);
    try {
      await Promise.all(fixture.children.map(run => run.done));
      // A cold-start daemon is detached from the clients, so their exits do not reap it.
      for (let i = 0; i < 80 && startingOwners().length; i++) await delay(25);
      signal("SIGKILL", live());
    } finally {
      clearTimeout(force);
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

async function ping(input, output = input) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  output.write(JSON.stringify({ id: 1, op: "ping" }) + "\n");
  try {
    for await (const line of lines) {
      const reply = JSON.parse(line);
      if (reply.id !== 1) continue;
      assert.equal(reply.result?.runtime, "typescript");
      assert.ok(Number.isSafeInteger(reply.result.pid) && reply.result.pid > 0);
      return reply.result.pid;
    }
    assert.fail("the installed owner closed without answering ping");
  } finally { lines.close(); }
}

async function socketOwner(socketPath) {
  const socket = createConnection(socketPath);
  socket.setTimeout(2_000, () => socket.destroy(Error("installed owner ping timed out")));
  try { return await ping(socket); }
  finally { socket.destroy(); }
}

async function waitForOwner(socketPath) {
  const until = Date.now() + 15_000;
  for (;;) {
    try { return await socketOwner(socketPath); }
    catch (error) {
      if (Date.now() >= until || !["ENOENT", "ECONNREFUSED"].includes(error.code)) throw error;
    }
    await delay(25);
  }
}

async function cliCall(fixture, name, args, env, read) {
  const { child, done } = traced(fixture, name, args, env);
  const deadline = setTimeout(() => child.kill("SIGKILL"), 20_000);
  try {
    const result = await read(child);
    child.stdout.resume();
    child.stdin.end();
    const { code, signal, stderr } = await done;
    assert.equal(signal, null, stderr);
    assert.equal(code, 0, stderr);
    return result;
  } finally { clearTimeout(deadline); }
}

async function injectDuplicate(fixture, engine) {
  const { child, done } = traced(fixture, "injected", [engine, ...daemonArgs],
    { ...fixture.env, REX_EFFORT_CONNECT_DAEMON: "1" });
  child.stdout.resume();
  child.stdin.end();
  const timeout = setTimeout(() => child.kill("SIGKILL"), 5_000);
  try {
    const { code, stderr } = await done;
    assert.equal(code, 0, stderr);
  } finally { clearTimeout(timeout); }
}

async function assertOneOwner(fixture, engine, expectedPid, caseName) {
  const starts = ownerStarts(fixture, engine);
  assert.equal(starts.length, 1, `${caseName}: expected one daemon launch, saw ${JSON.stringify(starts)}`);
  assert.equal(starts[0].pid, expectedPid);
  assert.ok(isFixtureProcess(fixture, expectedPid));
  assert.equal(await socketOwner(fixture.socket), expectedPid, "the same owner survives after its clients exit");
  return { pid: expectedPid, survivingOwners: 1, ownerLaunches: starts.length, duplicateLaunches: 0, ownerTrace: starts[0].name };
}

async function coldStart(cli, engine, inject) {
  return withFixture(engine, async fixture => {
    const env = { ...fixture.env, PATH: dirname(engine) + ":" + fixture.env.PATH };
    const pid = await cliCall(fixture, "cold-client", [cli, "serve", "--connect"], env,
      child => ping(child.stdout, child.stdin));
    if (inject) await injectDuplicate(fixture, engine);
    return assertOneOwner(fixture, engine, pid, "cold start");
  });
}

async function clientOnly(cli, engine, inject) {
  return withFixture(engine, async fixture => {
    const owner = traced(fixture, "existing-owner", [engine, ...daemonArgs]);
    owner.child.stdout.resume();
    const pid = await waitForOwner(fixture.socket);
    assert.equal(pid, owner.child.pid, "the socket belongs to the pre-existing owner");

    // The CLI gets the state socket, its own config path, and an empty tool path.
    const clientBin = join(fixture.dir, "client-bin");
    mkdirSync(clientBin);
    const env = { ...fixture.env, PATH: clientBin, REX_EFFORT_HOME: join(fixture.dir, "client") };
    // strace is outside the client's tool path. The public installed CLI is run with Node by absolute path.
    const output = await cliCall(fixture, "client-only", [cli, "settings", "--global", "--json"], env, async child => {
      let text = "";
      child.stdout.setEncoding("utf8");
      for await (const chunk of child.stdout) text += chunk;
      return text;
    });
    assert.equal(JSON.parse(output).find(row => row.key === "burst.default")?.value, ownerProfile,
      "the independently installed CLI reads the existing owner's private fixture config");
    if (inject) await injectDuplicate(fixture, engine);
    const evidence = await assertOneOwner(fixture, engine, pid, "client-only attach");
    assert.equal(evidence.ownerTrace, "existing-owner");
    return { ...evidence, clientOwnerLaunches: 0 };
  });
}

if (import.meta.main) {
  const [manifest, injection] = process.argv.slice(2);
  assert.ok(manifest, "Supply the short recovery artifact manifest");
  assert.ok(injection === undefined || ["--inject-second-owner=cold", "--inject-second-owner=attach"].includes(injection));
  const layout = await readInstalledArtifacts(manifest, root);
  assert.equal(layout.mode, "isolated");
  const { cli, engine } = layout.artifacts;
  console.log(JSON.stringify({
    artifacts: artifactEvidence(layout),
    coldStart: await coldStart(cli.entry, engine.entry, injection === "--inject-second-owner=cold"),
    clientOnly: await clientOnly(cli.entry, engine.entry, injection === "--inject-second-owner=attach"),
  }, null, 2));
}
