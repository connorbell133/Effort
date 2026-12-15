import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { artifactEvidence, readInstalledArtifacts } from "./installed-artifact-manifest.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const allClients = ["cli", "gateway", "desktop"];
const sha = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const ownerDefault = "renamed-owner-proof";
const kickoff = "Renamed executable cold-start proof.";
const shell = value => "'" + value.replaceAll("'", "'\\''") + "'";

async function eventually(read, label) {
  for (let remaining = 300; remaining > 0; remaining--) {
    const value = await read();
    if (value) return value;
    await delay(50);
  }
  throw Error("Timed out waiting for " + label);
}

async function ping(path) {
  const socket = createConnection(path);
  socket.setTimeout(2000, () => socket.destroy(Error("The owner did not answer ping")));
  try {
    await once(socket, "connect");
    const lines = createInterface({ input: socket });
    socket.write(JSON.stringify({ id: 1, op: "ping" }) + "\n");
    for await (const line of lines) {
      const reply = JSON.parse(line);
      if (reply.id !== 1) continue;
      assert.equal(reply.result.runtime, "typescript");
      assert.ok(Number.isSafeInteger(reply.result.pid) && reply.result.pid > 0);
      return reply.result.pid;
    }
    throw Error("The socket closed before identifying its owner.");
  } finally { socket.destroy(); }
}

function traceCommand(dir, name, command, args) {
  return ["/usr/bin/strace", "-D", "-qq", "-ff", "-s", "4096", "-e", "trace=execve,execveat", "-o", join(dir, "trace-" + name), command, ...args];
}

async function desktopPort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return String(port);
}

function executions(dir) {
  const strings = /"(?:[^"\\]|\\.)*"/g;
  const unquote = value => value.slice(1, -1).replace(/\\(["\\])/g, "$1");
  return readdirSync(dir).flatMap(file => {
    const entry = /^trace-(.+)\.(\d+)$/.exec(file);
    if (!entry) return [];
    return readFileSync(join(dir, file), "utf8").split("\n").flatMap(line => {
      const match = /^(?:execve\(|execveat\([^,]+, )("(?:[^"\\]|\\.)*"), \[((?:"(?:[^"\\]|\\.)*"|[^"\]])*)\].*= (0|-1 .*)$/.exec(line);
      if (!match) return [];
      const args = (match[2].match(strings) ?? []).map(unquote);
      return [{ label: entry[1], pid: Number(entry[2]), executable: unquote(match[1]), args, success: match[3] === "0" }];
    });
  });
}

function assertTrace(dir, client, mode, pid, { launcher, daemon }) {
  const entries = executions(dir);
  const owner = entries.filter(({ args, success }) => success && args.slice(-2).join(" ") === "serve --daemon");
  assert.equal(owner.length, 1, JSON.stringify(owner));
  assert.equal(owner[0].pid, pid);
  assert.equal(owner[0].label, mode === "attach" ? "seed-owner" : client);
  assert.deepEqual(owner[0].args, [process.execPath, daemon, "serve", "--daemon"]);
  const selected = entries.filter(entry => entry.success && entry.executable === launcher);
  const relays = selected.filter(entry => entry.args.slice(1).join(" ") === "serve --connect");
  assert.equal(relays.length, mode === "cold" || client === "desktop" ? 1 : 0, JSON.stringify(relays));
  for (const relay of relays) {
    assert.equal(relay.label, client);
    assert.deepEqual(relay.args, [launcher, "serve", "--connect"]);
  }
  // The desktop's current trace instrumentation starts a private diagnostics worker.
  const helpers = client === "desktop" ? selected.filter(({ args, label }) =>
    label === client && args.length === 3 && args[0] === launcher && args[1] === "desktop-diagnostics" && args[2]) : [];
  assert.ok(helpers.length <= 1, JSON.stringify(helpers));
  const expected = [...relays, ...helpers];
  const engineInvocations = entries.filter(({ executable, args }) => [executable, ...args.slice(0, 2)]
    .some(path => path === launcher || /(?:^|\/)rex-effort-engine$/.test(path)));
  for (const invoke of engineInvocations) {
    const node = invoke.success ? invoke.executable === process.execPath : basename(invoke.executable) === "node";
    const interpreter = node && invoke.args[0] === "node"
      && expected.some(entry => invoke.pid === entry.pid && invoke.args.slice(1).join("\0") === entry.args.join("\0"));
    assert.ok(invoke === owner[0] || expected.includes(invoke) || interpreter,
      "Unexpected compatibility or alternate engine execution: " + JSON.stringify(invoke));
  }
  return { pid, daemon: owner[0], relays, helpers };
}

function fixtureProcess(pid, state) {
  try {
    return readFileSync("/proc/" + pid + "/environ", "utf8").split("\0").includes("REX_EFFORT_STATE=" + state);
  } catch (error) {
    if (["ENOENT", "ESRCH", "EACCES"].includes(error.code)) return false;
    throw error;
  }
}

function stopFixture(dir, state, signal) {
  const pids = new Set(readdirSync(dir).flatMap(file => {
    const match = /^trace-.+\.(\d+)$/.exec(file);
    return match ? [Number(match[1])] : [];
  }));
  for (const pid of pids) {
    if (!fixtureProcess(pid, state)) continue;
    try { process.kill(pid, signal); }
    catch (error) { if (error.code !== "ESRCH") throw error; }
  }
}

async function scenario(client, mode, { directory, launcher, daemon }, artifacts) {
  const dir = join(directory, client + "-" + mode);
  const state = join(dir, "state");
  const socket = join(state, "serve.sock");
  const home = join(dir, "owner");
  const bin = join(dir, "bin");
  for (const path of [join(home, "efforts"), join(state, "Launcher", "briefs"), bin, join(dir, "client")]) mkdirSync(path, { recursive: true });
  writeFileSync(join(home, "burst.json"), JSON.stringify({
    default: ownerDefault,
    profiles: { [ownerDefault]: { agent: "fixture-shell" } },
    agents: { "fixture-shell": { cmd: "printf fixture" } },
  }));
  writeFileSync(join(home, "efforts", "Launcher.json"), JSON.stringify({ session: "Launcher" }));
  writeFileSync(join(state, "Launcher", "briefs", "team-lead-kickoff.md"), kickoff + "\n");
  writeFileSync(join(bin, "rex"), "#!" + process.execPath + "\n" + `
const fs = require("node:fs");
const { createInterface } = require("node:readline");
const args = process.argv.slice(2);
const reply = value => console.log(JSON.stringify(value));
const sessions = { sessions: [{ session_id: "session:launcher", label: "Launcher" }] };
const snapshot = { sid: "session:launcher", blocks: [], view: { windows: [] } };
if (args[0] === "do" && args[1] === "--all") {
  const fifo = JSON.parse(args[args.indexOf("--args") + 1]).fifo;
  createInterface({ input: fs.createReadStream(fifo) }).on("line", line => {
    const { id, op, method } = JSON.parse(line);
    if (op === "call" && method === "session.list") reply({ id, result: sessions });
    else if (op === "snap") reply({ id, result: snapshot });
    else reply({ id, error: "Unexpected scripted Rex link command" });
  });
} else if (args[0] === "session" && args[1] === "list") reply(sessions);
else if (args[0] === "do") reply(snapshot);
else process.exitCode = 1;
`, { mode: 0o700 });
  const path = [bin, dirname(process.execPath), "/usr/bin", "/bin"];
  const env = { HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: join(dir, "xdg"), SHELL: "/bin/sh",
    PATH: path.join(":"), REX_EFFORT_HOME: home, REX_EFFORT_STATE: state };
  assert.ok(path.every(entry => !existsSync(join(entry, "rex-effort-engine"))), "No canonical engine on PATH");
  assert.equal(existsSync(socket), false, "Every scenario starts with an isolated state directory");
  const clientEnv = {
    ...env,
    REX_EFFORT_HOME: mode === "attach" ? join(dir, "client") : home,
    ...(client === "desktop" || (client === "cli" && mode === "cold") ? { REX_EFFORT_ENGINE_EXECUTABLE: launcher } : {}),
  };
  if (mode === "attach" && client === "cli") clientEnv.PATH = bin;
  const children = [];
  let app, owner;
  function start(label, command, args, environment) {
    const [file, ...argv] = traceCommand(dir, label, command, args);
    const out = join(dir, label + ".stdout"), err = join(dir, label + ".stderr");
    const stdout = openSync(out, "w"), stderr = openSync(err, "w");
    let child;
    try { child = spawn(file, argv, { cwd: dir, env: environment, stdio: ["ignore", stdout, stderr] }); }
    finally { closeSync(stdout); closeSync(stderr); }
    const done = once(child, "exit");
    void done.catch(() => {});
    children.push({ child, done });
    return { child, done, out, err };
  }
  const locateOwner = async () => {
    try { return await ping(socket); }
    catch (error) {
      if (["ENOENT", "ECONNREFUSED"].includes(error.code)) return null;
      throw error;
    }
  };
  const settings = rows => assert.equal(rows.find(row => row.key === "burst.default")?.value, ownerDefault);
  try {
    if (mode === "attach") {
      const seed = start("seed-owner", process.execPath, [daemon, "serve", "--daemon"], env);
      owner = await eventually(locateOwner, "pre-existing " + client + " owner");
      assert.equal(owner, seed.child.pid);
    }
    if (client === "cli") {
      const args = mode === "cold" ? ["-e", "Launcher", "kickoff"] : ["settings", "--global", "--json"];
      const child = start(client, process.execPath, [artifacts.cli.entry, ...args], clientEnv);
      const kill = setTimeout(() => child.child.kill("SIGKILL"), 20_000);
      try {
        const [code, signal] = await child.done;
        assert.equal(signal, null);
        assert.equal(code, 0, readFileSync(child.err, "utf8"));
        const output = readFileSync(child.out, "utf8");
        if (mode === "cold") assert.ok(output.includes(kickoff), "The installed CLI reads the owner kickoff");
        else settings(JSON.parse(output));
      } finally { clearTimeout(kill); }
    } else if (client === "gateway") {
      const args = ["--socket", socket, "--port", "0", ...(artifacts.web ? ["--web-root", dirname(artifacts.web.entry)] : []),
        ...(mode === "cold" ? ["--engine-executable", launcher] : [])];
      const child = start(client, process.execPath, [artifacts.gateway.entry, ...args], clientEnv);
      const url = await eventually(() => {
        const stderr = readFileSync(child.err, "utf8");
        if (child.child.exitCode !== null || child.child.signalCode !== null) throw Error(stderr);
        return /Effort bridge on (http:\/\/127\.0\.0\.1:\d+)/.exec(stderr)?.[1];
      }, "gateway bind");
      const rows = await eventually(async () => {
        const response = await fetch(url + "/bridge/settings", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(["", true]),
          signal: AbortSignal.timeout(2000),
        });
        return response.ok ? response.json() : null;
      }, "gateway owner settings");
      settings(rows);
    } else {
      assert.ok(process.env.DISPLAY, "The installed Electron check needs an X display");
      const { _electron } = await import("playwright-core");
      const traced = join(dir, "desktop-argv");
      const command = traceCommand(dir, client, artifacts.desktop.entry, []);
      writeFileSync(traced, "#!/bin/sh\nexec " + command.map(shell).join(" ") + ' "$@"\n', { mode: 0o700 });
      app = await _electron.launch({
        executablePath: traced, args: ["--disable-gpu"], cwd: dir,
        env: { ...clientEnv, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY ?? "",
          REX_EFFORT_USER_DATA: join(dir, "app"), REX_EFFORT_HTTP_PORT: await desktopPort() },
      });
      assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
      const page = await app.firstWindow();
      page.setDefaultTimeout(20_000);
      await page.waitForFunction(() => typeof window.rexEffort?.settings === "function");
      assert.equal(new URL(page.url()).protocol, "file:");
      settings(await page.evaluate(() => window.rexEffort.settings("", true)));
    }
    const pid = await eventually(locateOwner, client + " owner socket");
    if (owner) assert.equal(pid, owner, "client attached to the pre-existing owner");
    owner = pid;
    assert.ok(fixtureProcess(owner, state), "The socket owner belongs to this scenario");
    const bound = assertTrace(dir, client, mode, owner, { launcher, daemon });
    return { client, mode, ...bound };
  } finally {
    const force = setTimeout(() => stopFixture(dir, state, "SIGKILL"), 5_000);
    try {
      // Playwright can wait on traced pipes held open by the detached owner. Start cleanup before awaiting it.
      const closeDesktop = app?.close();
      stopFixture(dir, state, "SIGTERM");
      await Promise.race([Promise.allSettled([closeDesktop, ...children.map(({ done }) => done)]), delay(7_000, undefined, { ref: false })]);
      // Cold owners detach from their client, and cannot be awaited as direct children.
      for (let remaining = 80; remaining > 0 && existsSync(socket); remaining--) await delay(25);
      stopFixture(dir, state, "SIGKILL");
    } finally { clearTimeout(force); }
  }
}

export async function installedExecutables(artifacts, clients = allClients) {
  assert.equal(process.platform, "linux", "Installed executable proof uses Linux strace and /proc");
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "eft-exec-")));
  try {
    const bundle = join(directory, "external owner");
    const entry = relative(artifacts.engine.root, artifacts.engine.entry);
    assert.equal(entry, "bin/rex-effort-engine");
    cpSync(artifacts.engine.root, bundle, { recursive: true, verbatimSymlinks: true });
    // Clients execute the renamed copy. The relocated engine retains its sealed internal daemon entry.
    const daemon = join(bundle, entry);
    const launcher = join(dirname(daemon), "alternate owner");
    copyFileSync(daemon, launcher);
    const entrySha256 = sha(artifacts.engine.entry);
    assert.equal(sha(daemon), entrySha256);
    assert.equal(sha(launcher), entrySha256);
    const results = [];
    for (const client of clients) {
      for (const mode of ["cold", "attach"]) {
        try {
          results.push(await scenario(client, mode, { directory, launcher, daemon }, artifacts));
        } catch (error) {
          results.push({ client, mode, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    return { launcher, daemon, entrySha256, results };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [manifest] = process.argv.slice(2);
  assert.ok(manifest, "Supply a verified installed-client artifact manifest");
  const layout = await readInstalledArtifacts(manifest, root);
  assert.equal(layout.mode, "isolated");
  assert.equal(new Set(Object.values(layout.artifacts).map(artifact => artifact.revision)).size, 1,
    "The proof needs artifacts from the same revision");
  const results = await installedExecutables(layout.artifacts);
  console.log(JSON.stringify({ artifacts: artifactEvidence(layout), ...results }, null, 2));
  for (const failure of results.results.filter(result => result.error)) {
    console.error(failure.client + " " + failure.mode + " failed. " + failure.error);
    process.exitCode = 1;
  }
}
