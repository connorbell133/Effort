// EFT-231: the same installed clients against the independent Python peer, with the Node engine's inventory for comparison.
// Usage: xvfb-run -a node apps/desktop/scripts/installed-peer.mjs ARTIFACTS_JSON REPORT_JSON (set CHROMIUM_PATH).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { artifactEvidence, readInstalledArtifacts } from "./installed-artifact-manifest.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const effort = "Shared";
const live = "block:worker";
const archivedBlock = "block:archived";
const requestId = "0fc11971-03c8-4fc9-9265-6ea0d41b48d1";
export const scope = "The independent peer proves interchangeability only for the operations it advertises. "
  + "Every other operation must fail explicitly, with no private Node helper standing in.";

async function eventually(read, label, attempts = 300) {
  let last;
  for (let remaining = attempts; remaining > 0; remaining--) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) { last = error; }
    await delay(50);
  }
  throw Error("Timed out waiting for " + label + (last ? ": " + last.message : ""));
}

const records = file => existsSync(file)
  ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];

/** A JSONL conversation over one relay process: the client's view of the owner, byte for byte. */
function relay(launcher, env, mode = "--connect") {
  const child = spawn(launcher, ["serve", mode], { env, stdio: ["pipe", "pipe", "pipe"] });
  const frames = [];
  const waiters = new Set();
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  createInterface({ input: child.stdout }).on("line", line => {
    frames.push(JSON.parse(line));
    for (const wake of waiters) wake();
  });
  const exited = once(child, "exit");
  async function next(test, label) {
    for (;;) {
      const index = frames.findIndex(test);
      if (index >= 0) return frames.splice(index, 1)[0];
      if (child.exitCode !== null) throw Error(label + ": relay exited. " + stderr);
      await Promise.race([new Promise(resolve => waiters.add(resolve)), delay(5000).then(() => { throw Error("Timed out on " + label); })]);
    }
  }
  return {
    child, exited, stderr: () => stderr,
    link: () => next(frame => "link" in frame, "link greeting"),
    async request(frame) {
      child.stdin.write(JSON.stringify(frame) + "\n");
      return next(reply => reply.id === frame.id && !("link" in reply), String(frame.op));
    },
    async close() {
      child.stdin.end();
      if (child.exitCode === null) child.kill("SIGTERM");
      await exited;
    },
  };
}

function stage(directory) {
  const contract = join(directory, "contract");
  const checkout = join(directory, "checkout");
  cpSync(join(root, "engine/protocol"), contract, { recursive: true });
  // The public corpus names its repository /fixture. Point it at a real Git checkout so the installed hook can run.
  for (const file of readdirSync(contract).filter(name => name.endsWith(".json"))) {
    const path = join(contract, file);
    const relocated = readFileSync(path, "utf8").replace(/"\/fixture(?=["/])/g, JSON.stringify(checkout).slice(0, -1));
    writeFileSync(path, relocated);
  }
  // The installed CLI reads a live Board only when it carries a queue; without one it takes its local read path. The
  // published seed Board omits the optional queue, so the staged peer serves it with an empty one.
  const streamPath = join(contract, "board-stream-v1.fixtures.json");
  const stream = JSON.parse(readFileSync(streamPath, "utf8"));
  const seed = stream.events.find(step => step.snapshot?.blocks?.length).snapshot;
  assert.equal(seed.queue, undefined);
  seed.queue = [];
  writeFileSync(streamPath, JSON.stringify(stream, null, 2) + "\n");
  mkdirSync(join(checkout, "src"), { recursive: true });
  mkdirSync(join(checkout, "guards", "fixture"), { recursive: true });
  for (const name of ["example", "denied"]) writeFileSync(join(checkout, "src", name), "Fixture edit target\n");
  for (const args of [["init", "--quiet", checkout], ["-C", checkout, "config", "core.hooksPath", join(checkout, "guards", "fixture")]]) {
    const git = spawnSync("git", args, { encoding: "utf8" });
    assert.equal(git.status, 0, git.stderr);
  }
  const launcher = join(directory, "peer owner");
  // Clients run it with a minimal PATH, so name the interpreter rather than look it up.
  const python = spawnSync("python3", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).stdout.trim();
  assert.ok(python.startsWith("/"), "Python 3 runs the independent peer");
  const source = readFileSync(join(root, "apps/desktop/scripts/installed-peer-owner.py"), "utf8");
  writeFileSync(launcher, source.replace(/^#!.*\n/, "#!" + python + "\n"), { mode: 0o755 });
  return { contract, checkout, launcher };
}

function environment(directory, name, extra = {}) {
  const state = join(directory, name);
  const home = join(state, "home");
  mkdirSync(home, { recursive: true });
  const env = {
    HOME: home, TMPDIR: state, XDG_CONFIG_HOME: join(state, "xdg"), SHELL: "/bin/sh",
    PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    REX_EFFORT_HOME: home, REX_EFFORT_STATE: state, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(state, "gitconfig"),
    ...extra,
  };
  assert.ok(env.PATH.split(":").every(entry => !existsSync(join(entry, "rex-effort-engine")) && !existsSync(join(entry, "rex"))),
    "No engine or Rex on PATH");
  return { state, env };
}

/** Stop every peer this scenario started. Returns the PIDs that were still running, which must be at most one. */
async function stopOwner(state) {
  const running = records(join(state, "starts.jsonl")).map(start => start.pid).filter(pid => {
    try { process.kill(pid, "SIGTERM"); return true; }
    catch (error) { if (error.code !== "ESRCH") throw error; return false; }
  });
  for (const pid of running) await eventually(() => {
    try { process.kill(pid, 0); return false; }
    catch (error) { return error.code === "ESRCH"; }
  }, "peer exit");
  rmSync(join(state, "serve.sock"), { force: true });
  rmSync(join(state, "owner.json"), { force: true });
  return running;
}

function helperCalls(state) {
  return records(join(state, "invocations.jsonl")).filter(({ args }) => !(args[0] === "serve" && ["--connect", "--connect-only"].includes(args[1])));
}

/** Discovery, capability inventory and coded refusals over the raw wire. */
async function discovery(directory, { launcher }) {
  const { state, env } = environment(directory, "discovery");
  const absent = spawnSync(launcher, ["serve", "--connect-only"], { env, input: "", encoding: "utf8" });
  assert.notEqual(absent.status, 0, "connect-only must not start an owner");
  assert.equal(existsSync(join(state, "serve.sock")), false);
  const first = relay(launcher, env), second = relay(launcher, env);
  try {
    const pings = [];
    for (const client of [first, second]) {
      assert.equal((await client.link()).link, "up");
      pings.push((await client.request({ id: 1, op: "ping" })).result);
    }
    assert.deepEqual(pings[0], pings[1]);
    const advertised = pings[0];
    assert.equal(advertised.implementation, "effort-python-peer");
    assert.equal(advertised.protocol.version, 1);
    const refusals = [];
    for (const [frame, expected] of [
      [{ id: 2, version: 1, op: "settings.global", params: {} }, "unsupported_operation"],
      [{ id: 3, version: 1, op: "transcript.slice", params: { effort, block: live } }, "unsupported_operation"],
      [{ id: 4, version: 99, op: "board", params: { effort } }, "unsupported_version"],
      [{ id: 5, version: 1, op: "board", params: { effort: 7 } }, "invalid_request"],
      [{ id: 6, version: 1, op: "terminal.capture", params: { effort: "Other", block: live, lines: 20 } }, "operation_failed"],
    ]) {
      const reply = await first.request(frame);
      assert.equal(reply.code, expected, JSON.stringify(reply));
      refusals.push({ op: frame.op, version: frame.version, code: reply.code });
    }
    const attach = relay(launcher, env, "--connect-only");
    assert.equal((await attach.link()).link, "up");
    await attach.close();
    const starts = records(join(state, "starts.jsonl"));
    assert.equal(starts.length, 1, "Concurrent relays and attach-only share one owner");
    return { implementation: advertised.implementation, runtime: advertised.runtime, protocol: advertised.protocol, refusals, ownerStarts: starts.length };
  } finally {
    await Promise.all([first.close(), second.close()]);
    await stopOwner(state);
  }
}

function startProcess(dir, label, command, args, env) {
  const out = join(dir, label + ".stdout"), err = join(dir, label + ".stderr");
  const child = spawn(command, args, { env, cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const done = once(child, "exit").then(([code, signal]) => {
    writeFileSync(out, stdout);
    writeFileSync(err, stderr);
    return { code, signal, stdout, stderr };
  });
  return { child, done, stderr: () => stderr };
}

async function runCli(dir, artifacts, env, args) {
  const run = startProcess(dir, "cli-" + args.join("-").replace(/[^a-z-]/gi, ""), process.execPath, [artifacts.cli.entry, ...args], env);
  const kill = setTimeout(() => run.child.kill("SIGKILL"), 20_000);
  try { return await run.done; } finally { clearTimeout(kill); }
}

function hook(artifacts, env, checkout, file) {
  const config = JSON.parse(readFileSync(join(artifacts.engine.root, "hooks/hooks.json"), "utf8"));
  const command = config.hooks.PreToolUse[0].hooks[0].command;
  const input = { session_id: "fixture-thread", cwd: checkout, tool_name: "Edit", tool_input: { file_path: join(checkout, "src", file) } };
  const result = spawnSync("/bin/sh", ["-c", command], {
    cwd: checkout, input: JSON.stringify(input), encoding: "utf8", timeout: 15_000,
    env: { ...env, REX_BLOCK: live, CLAUDE_PLUGIN_ROOT: artifacts.engine.root, CLAUDE_PROJECT_DIR: checkout, REX_EFFORT_NODE: process.execPath },
  });
  assert.equal(result.status, 0, file + " hook: " + result.stderr);
  const output = result.stdout.trim();
  const decision = output ? JSON.parse(output).hookSpecificOutput : null;
  return { file, decision: decision?.permissionDecision ?? "allow", reason: decision?.permissionDecisionReason ?? null };
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return String(port);
}

/** The installed gateway, Chromium, CLI, hook and Electron desktop against one peer owner, through a lost reply and a restart. */
async function clients(directory, staged, artifacts, playwright) {
  const { launcher, checkout } = staged;
  const { state, env } = environment(directory, "clients");
  const audit = () => records(join(state, "requests.jsonl"));
  const clientEnv = { ...env, REX_EFFORT_ENGINE_EXECUTABLE: launcher };
  const result = { gateway: {}, cli: {}, hook: [], desktop: {}, recovery: {} };
  let gateway, browser, app;
  try {
    // A fresh gateway starts the owner on demand through the configured executable.
    gateway = startProcess(state, "gateway", process.execPath, [artifacts.gateway.entry, "--socket", join(state, "serve.sock"),
      "--port", "0", "--web-root", dirname(artifacts.web.entry), "--engine-executable", launcher], env);
    const url = await eventually(() => {
      if (gateway.child.exitCode !== null) throw Error(gateway.stderr());
      return /Effort bridge on (http:\/\/127\.0\.0\.1:\d+)/.exec(gateway.stderr())?.[1];
    }, "gateway bind");
    browser = await playwright.chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    await page.route("**/*", route => route.request().url().startsWith(url + "/") ? route.continue() : route.abort());
    assert.equal((await page.goto(url + "/bridge/info")).status(), 200);
    const call = async (op, args, status = 200) => {
      const response = await page.evaluate(async ([op, args]) => {
        const reply = await fetch("/bridge/" + op, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
        return { status: reply.status, body: await reply.json() };
      }, [op, args]);
      assert.equal(response.status, status, op + ": " + JSON.stringify(response.body));
      return response.body;
    };
    // Scoped reads resolve the selection before any Board visit. The first one waits while the owner starts.
    const scoped = await eventually(async () => {
      const response = await page.evaluate(async args => {
        const reply = await fetch("/bridge/capture", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
        return { status: reply.status, body: await reply.json() };
      }, [{ effort, block: live }]);
      if (response.status === 200) return response.body;
      // Until the gateway has the owner's greeting it answers a typed 503 (EFT-277), never a 500.
      assert.equal(response.status, 503, JSON.stringify(response));
      assert.equal(response.body.code, "engine_starting", JSON.stringify(response));
    }, "gateway owner start");
    assert.ok(scoped.includes(live));
    assert.ok((await call("capture", [archivedBlock])).includes(archivedBlock));
    const portfolio = await call("portfolio", []);
    assert.deepEqual(portfolio.map(row => row.name), [effort]);
    const before = await call("board", [effort]);
    assert.equal(before.name, effort);
    // An operation the peer does not advertise is refused, not served some other way.
    const refused = await call("settings", [effort], 500);
    result.gateway = { firstReads: audit().filter(row => row.disposition !== "discovery").map(row => row.request.op), unsupportedSettings: refused };
    const document = await page.goto(url + "/local/" + effort, { waitUntil: "domcontentloaded" });
    assert.equal(document.status(), 200);
    await page.getByText(effort).first().waitFor({ timeout: 15_000 });
    result.gateway.rendered = "Board page shows " + effort;

    const cliBoard = await runCli(state, artifacts, clientEnv, ["-e", effort, "board", "--json"]);
    assert.equal(cliBoard.code, 0, cliBoard.stderr);
    assert.equal(JSON.parse(cliBoard.stdout).name, effort);
    const cliSettings = await runCli(state, artifacts, clientEnv, ["settings", "--global", "--json"]);
    assert.notEqual(cliSettings.code, 0, "The CLI refuses an operation the peer lacks");
    result.cli = { board: "exit 0", unsupportedSettings: { exit: cliSettings.code, stderr: cliSettings.stderr.trim().split("\n").at(-1) } };

    result.hook = ["example", "denied"].map(file => hook(artifacts, env, checkout, file));
    assert.deepEqual(result.hook.map(row => row.decision), ["allow", "deny"]);

    // The packaged desktop attaches to the same owner and renders its Board.
    assert.ok(process.env.DISPLAY, "The installed Electron check needs an X display");
    app = await playwright._electron.launch({
      executablePath: artifacts.desktop.entry, args: ["--disable-gpu"], cwd: state,
      env: { ...clientEnv, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY ?? "",
        REX_EFFORT_USER_DATA: join(state, "app"), REX_EFFORT_HTTP_PORT: await freePort() },
    });
    const window = await app.firstWindow();
    window.setDefaultTimeout(20_000);
    await window.waitForFunction(() => typeof window.rexEffort?.board === "function");
    const desktopPortfolio = await window.evaluate(() => window.rexEffort.portfolio());
    assert.deepEqual(desktopPortfolio.map(row => row.name), [effort]);
    await window.getByText(effort).first().waitFor();
    const desktopSettings = await window.evaluate(() => window.rexEffort.settings("", true).then(() => "served", error => String(error.message ?? error)));
    assert.notEqual(desktopSettings, "served", "Desktop refuses an operation the peer lacks");
    result.desktop = { portfolio: desktopPortfolio.map(row => row.name), rendered: "sidebar shows " + effort, unsupportedSettings: desktopSettings };

    // A real launch from the browser: the peer commits it and drops the reply.
    const choices = { name: "builder", profile: "fixture", repo: checkout };
    assert.ok((await call("burstCheck", [effort, choices])).agent);
    const uncertain = await call("burst", [effort, { ...choices, task: "Fixture launch", requestId }]);
    assert.equal(uncertain.requestId, requestId);
    const firstOwner = JSON.parse(readFileSync(join(state, "owner.json"), "utf8")).pid;
    // A deliberate restart under the startup lock: the replacement owner starts with Rex down and the receipt it
    // committed, and reconnecting clients wait for it rather than start a competing owner.
    const restart = relay(launcher, { ...env, EFFORT_PEER_START_DOWN: "1", EFFORT_PEER_RESTART: "1" });
    try {
      assert.equal((await restart.link()).link, "down");
      const lookup = await eventually(async () => {
        const response = await page.evaluate(async args => {
          const reply = await fetch("/bridge/operationLookup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
          return { status: reply.status, body: await reply.json() };
        }, [effort, requestId]);
        return response.status === 200 && response.body ? response.body : null;
      }, "receipt lookup after restart");
      assert.equal(lookup.result.requestId, requestId);
      const after = await call("board", [effort]);
      assert.notEqual(after.revision.epoch, before.revision.epoch, "The restarted owner has a new Board epoch");
      assert.ok(after.blocks.some(row => row.id === lookup.result.block));
      const desktopBoard = await eventually(async () => {
        const board = await window.evaluate(name => window.rexEffort.board(name), effort);
        return board.blocks.some(row => row.id === lookup.result.block) ? board : null;
      }, "desktop Board after restart");
      const secondOwner = JSON.parse(readFileSync(join(state, "owner.json"), "utf8")).pid;
      assert.notEqual(secondOwner, firstOwner);
      const creates = audit().filter(row => row.request.op === "burst.create");
      assert.deepEqual(creates.map(row => row.disposition), ["committed_without_reply"], "One dispatch, no retry");
      result.recovery = {
        firstReceiptPhase: uncertain.phase, lookupPhase: lookup.result.phase, requestId, block: lookup.result.block,
        owners: [firstOwner, secondOwner], newEpoch: true, desktopSawLaunchedBlock: desktopBoard.blocks.length,
        burstCreateDispatches: creates.length, receipts: Object.keys(JSON.parse(readFileSync(join(state, "receipt.json"), "utf8"))).length,
      };
    } finally { await restart.close(); }
    result.ownerStarts = records(join(state, "starts.jsonl"));
    assert.deepEqual(result.ownerStarts.map(start => start.startDown), [false, true], "Exactly one replacement owner");
    assert.deepEqual(records(join(state, "stops.jsonl")).map(stop => stop.pid), [result.recovery.owners[0]]);
    result.operations = Object.entries(audit().reduce((counts, { request, disposition }) => {
      const key = (request.op ?? "?") + " " + disposition;
      counts[key] = (counts[key] ?? 0) + 1;
      return counts;
    }, {})).map(([key, count]) => ({ request: key, count }));
    result.helperInvocations = helperCalls(state);
    assert.deepEqual(result.helperInvocations, [], "No client ran a private engine helper against the peer");
    return result;
  } finally {
    await app?.close().catch(() => {});
    await browser?.close().catch(() => {});
    if (gateway && gateway.child.exitCode === null) gateway.child.kill("SIGTERM");
    await gateway?.done;
    await stopOwner(state);
  }
}

/** The installed hook fails closed when the peer answers an edit check with an unrecognised result. */
async function malformedHook(directory, { launcher, checkout }, artifacts) {
  const { state, env } = environment(directory, "malformed");
  const start = relay(launcher, { ...env, EFFORT_PEER_AMBIGUOUS_TOUCH: "1" });
  try {
    assert.equal((await start.link()).link, "up");
    const checked = hook(artifacts, env, checkout, "example");
    assert.equal(checked.decision, "deny");
    assert.equal(records(join(state, "requests.jsonl")).at(-1).request.op, "checkout.touched");
    return checked;
  } finally {
    await start.close();
    await stopOwner(state);
  }
}

/** The installed Node engine's own inventory, for the side-by-side record. */
async function nodeInventory(directory, artifacts) {
  const { state, env } = environment(directory, "node");
  const daemon = spawn(process.execPath, [artifacts.engine.entry, "serve", "--daemon"], { env, stdio: "ignore" });
  try {
    const socket = join(state, "serve.sock");
    return await eventually(async () => {
      const connection = createConnection(socket);
      try {
        await once(connection, "connect");
        connection.write(JSON.stringify({ id: 1, op: "ping" }) + "\n");
        for await (const line of createInterface({ input: connection })) {
          const reply = JSON.parse(line);
          if (reply.id === 1) return { implementation: reply.result.implementation, runtime: reply.result.runtime, protocol: reply.result.protocol };
        }
      } finally { connection.destroy(); }
    }, "Node engine ping");
  } finally {
    daemon.kill("SIGTERM");
    await once(daemon, "exit");
  }
}

export async function installedPeer(artifacts) {
  assert.equal(process.platform, "linux", "The installed peer proof uses Linux process controls");
  assert.ok(process.env.CHROMIUM_PATH, "Set CHROMIUM_PATH to the installed Chromium executable");
  const playwright = await import("playwright-core");
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "eft-peer-")));
  try {
    const staged = stage(directory);
    const node = await nodeInventory(directory, artifacts);
    const peer = await discovery(directory, staged);
    const run = await clients(directory, staged, artifacts, playwright);
    const failClosed = await malformedHook(directory, staged, artifacts);
    const peerOps = new Set(peer.protocol.operations);
    return {
      scope,
      engines: {
        node: { ...node, operationCount: node.protocol.operations.length },
        peer: { ...peer, operationCount: peerOps.size },
      },
      peerLacks: node.protocol.operations.filter(op => !peerOps.has(op)).length,
      clients: run,
      malformedHook: failClosed,
      dependencies: { rex: "none (the peer serves fixed public-corpus data)", git: "real", harness: "none", chromium: process.env.CHROMIUM_PATH ? "installed" : null },
    };
  } finally {
    if (process.env.EFFORT_PEER_KEEP) console.error("Kept " + directory);
    else rmSync(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [manifest, output] = process.argv.slice(2);
  assert.ok(manifest && output, "Supply a verified installed-client artifact manifest and a report path");
  const layout = await readInstalledArtifacts(manifest, root);
  assert.equal(layout.mode, "isolated");
  assert.equal(new Set(Object.values(layout.artifacts).map(artifact => artifact.revision)).size, 1,
    "The proof needs artifacts from the same revision");
  const report = await installedPeer(layout.artifacts);
  writeFileSync(output, JSON.stringify({ artifacts: artifactEvidence(layout), ...report }, null, 2) + "\n");
}
