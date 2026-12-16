// Exercise the CLI, browser and packaged desktop against disposable Git, Rex and supervisor fixtures.
// Installed runs take staged archive manifests. Use Linux with Node 24, Git, Chromium, and an X display.
// CHROMIUM_PATH=/path/to/chromium xvfb-run -a node apps/desktop/scripts/burst-launch.test.mjs \
//   --installed-artifacts=/path/to/current.json --installed-baseline=/path/to/m8.json --installed-skew-only
// Use --installed-recovery without a baseline for the recovery checks, or --samples=10 for matched timing.
// Collect --trace in a separate run. The Linux runtime proof uses scripted Rex and does not attest to a release assembly or signing.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { _electron, chromium } from "playwright-core";
import { address } from "../../../engine/node/src/engine/supervisor.ts";
import { proofEngineClient as serveLink } from "./proof-engine-client.mjs";
import { burstResultLine } from "../../../engine/node/src/shared/burstResult.ts";
import { burstArgs, burstCheckArgs } from "../../../engine/node/src/adapters/args.ts";
import { burstRequestKey } from "@effort/ui/burst-recovery";
import { INCIDENT_STORAGE_KEY } from "../../../engine/node/src/shared/incidents.ts";
import { BURST_CONFIRMATION_PREFIX } from "@effort/ui/burst-metrics";
import { readInstalledArtifacts } from "./installed-artifact-manifest.mjs";
import { installedClientProof, installedVersionRefusal } from "./installed-client-proof.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const entry = process.env.EFFORT_BURST_ENGINE_ENTRY
  ? resolve(process.env.EFFORT_BURST_ENGINE_ENTRY)
  : join(root, "bin/rex-effort");
const worker = join(root, "apps/desktop/scripts/fixtures/burst-bridge.mjs");
const rex = readFileSync(new URL("./fixtures/burst-rex.cjs", import.meta.url), "utf8");
const effort = "Baseline";
const profile = "fixture";
const task = "- preserve this literal task";
const denied = /Checkout policy .* refuses this burst: .* is protected/;
// The same refusal from the app: its own words, with no CLI flags (EFT-288).
const deniedInApp = /is protected: no burst may write there\. Choose Automatic or New worktree from a repo/;
const failed = /Failed exited right after starting/;
const recovery = process.argv.includes("--recovery");
const clientRecovery = process.argv.includes("--client-recovery");
const confirmation = process.argv.includes("--confirmation");
const mixedVersion = process.argv.includes("--mixed-version");
const fileRecoveryFlag = "--file-recovery-from=";
const fileRecoveryFrom = process.argv.find(arg => arg.startsWith(fileRecoveryFlag))?.slice(fileRecoveryFlag.length);
const livePackageUpgrade = process.argv.includes("--live-package-upgrade");
const cliOnly = livePackageUpgrade || recovery || mixedVersion || fileRecoveryFrom !== undefined || process.argv.includes("--cli-only");
const trace = process.argv.includes("--trace");
const desktopRecovery = process.argv.includes("--desktop-client-recovery");
const desktopFlag = "--desktop-executable=";
const desktop = process.argv.find(arg => arg.startsWith(desktopFlag))?.slice(desktopFlag.length);
if (desktop !== undefined) {
  assert.ok(desktop && existsSync(resolve(desktop)), "Pass the executable from a packaged Effort desktop build");
  assert.ok(trace && platform() === "linux", "The packaged desktop proof requires --trace and Linux strace");
}
if (desktopRecovery) assert.ok(desktop, "Pass --desktop-executable for packaged desktop recovery");
const valueFlag = flag => process.argv.find(arg => arg.startsWith(flag + "="))?.slice(flag.length + 1);
const installedArtifacts = valueFlag("--installed-artifacts");
const installedBaseline = valueFlag("--installed-baseline");
const installedRecovery = process.argv.includes("--installed-recovery");
const installedSkewOnly = process.argv.includes("--installed-skew-only");
const installedSkew = installedSkewOnly || process.argv.includes("--installed-skew");
const countArg = process.argv.find(arg => arg.startsWith("--samples="));
const samples = Number(countArg?.split("=")[1] ?? "1");
assert.ok(Number.isSafeInteger(samples) && samples > 0, "--samples must be a positive integer");
if (installedArtifacts !== undefined) {
  assert.ok(installedArtifacts, "Supply the path to the candidate artifact manifest");
  assert.ok(platform() === "linux" && process.env.CHROMIUM_PATH && process.env.DISPLAY,
    "The installed proof needs Linux, Chromium, and an X display for packaged Electron");
  assert.ok(!installedSkew || installedBaseline, "Version skew requires the Milestone 8 artifact manifest");
  assert.ok(!installedSkewOnly || !installedRecovery, "Recovery is a same-version run");
} else {
  assert.ok(!installedBaseline && !installedRecovery && !installedSkew, "Use installed options with --installed-artifacts");
}
if (!cliOnly && desktop === undefined && !installedArtifacts) {
  assert.ok(process.env.CHROMIUM_PATH, "Set CHROMIUM_PATH to an installed Chromium or Chrome");
  assert.ok(existsSync(join(root, "apps/desktop/out/renderer/index.html")), "Run pnpm --dir apps/desktop build first");
}

const readJson = path => JSON.parse(readFileSync(path, "utf8"));
const json = (path, value) => writeFileSync(path, JSON.stringify(value));
const git = (env, cwd, ...args) => execFileSync("git", args, { env, cwd, encoding: "utf8", stdio: "pipe" }).trim();
const eventual = async (read, desc) => {
  for (let i = 0; i < 240; i++) {
    const value = await read();
    if (value) return value;
    await delay(40);
  }
  throw Error("Timed out: " + desc);
};
const stop = async ({ child, done }) => {
  if (child.exitCode === null && child.signalCode === null) child.kill();
  const timeout = setTimeout(() => child.kill("SIGKILL"), 5000).unref();
  try { await done; } finally { clearTimeout(timeout); }
};

async function withFixture(run) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "eft114-")));
  const repo = join(dir, "repo");
  const state = join(dir, "state");
  const config = join(dir, "config", "efforts");
  const bin = join(dir, "bin");
  const trees = join(dir, "trees");
  const gitConfig = join(dir, "gitconfig");
  const id = () => "block:" + randomUUID();
  const ids = { Cold: id(), Warm: id(), Failed: id(), Lost: id(), Lead: id(), Predecessor: id() };
  const env = {
    PATH: bin + delimiter + process.env.PATH,
    HOME: dir, TMPDIR: dir, XDG_CACHE_HOME: join(dir, "cache"), XDG_CONFIG_HOME: join(dir, "config-xdg"),
    SHELL: "/bin/sh", LANG: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: gitConfig,
    GIT_TERMINAL_PROMPT: "0", REX_EFFORT_HOME: join(dir, "config"), REX_EFFORT_STATE: state,
    EFFORT_BURST_FIXTURE: dir,
  };
  const launchers = [];
  const supervisors = [];
  function start(args, ipc = false, tracePrefix = ipc ? "trace-bridge" : undefined, settings = {}) {
    const [cmd, ...argv] = trace && tracePrefix
      ? traceCommand(join(dir, tracePrefix), args, true)
      : [process.execPath, ...args];
    const child = spawn(cmd, argv, { cwd: repo, env: { ...env, ...settings }, stdio: ["ignore", "ignore", "pipe", ...(ipc ? ["ipc"] : [])] });
    let stderr = "";
    child.stderr.on("data", data => { stderr += data; });
    const processHandle = { child, done: once(child, "close"), stderr: () => stderr };
    launchers.push(processHandle);
    return processHandle;
  }
  try {
    for (const path of [repo, state, config, bin, trees]) mkdirSync(path, { recursive: true });
    writeFileSync(gitConfig, "[user]\nname = Fixture\nemail = fixture@example.invalid\n");
    git(env, repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "README.md"), "A local benchmark fixture.\n");
    git(env, repo, "add", "README.md");
    git(env, repo, "commit", "-qm", "fixture");
    git(env, repo, "worktree", "add", "-qb", "predecessor", join(trees, "predecessor"));
    const stateFile = join(state, "state.json");
    json(stateFile, { spawned: { [ids.Predecessor]: { name: "Predecessor", dir: join(trees, "predecessor"), kind: "opencode" } } });
    json(join(config, effort + ".json"), {
      session: effort, state: stateFile, orchestrator: "Lead", auto_detach: false, nudge_max: 0,
      burst: { default: profile, worktrees: trees, agents: { fixture: { cmd: "fixture-harness", kind: "opencode" } },
        profiles: { fixture: { agent: "fixture", place: "worktree", until: "report", skills: [] } } },
    });
    json(join(dir, "rex.json"), { sid: "session:" + randomUUID(), ids });
    json(join(dir, "blocks.json"), Object.fromEntries(["Lead", "Predecessor"].map(name => [ids[name], {
      block: { block_id: ids[name], label: name, creator_name: "com.superlogical.terminal" },
      status: { records: [{ app: "opencode", state: "working" }] },
      process: { foreground: { cwd: name === "Lead" ? repo : join(trees, "predecessor"), name: "fixture-harness" } },
    }])));
    writeFileSync(join(dir, "events.jsonl"), "");
    writeFileSync(join(bin, "rex"), "#!" + process.execPath + "\n" + rex, { mode: 0o700 });
    for (const name of ["Cold", "Warm", "Failed"]) {
      const socket = address(ids[name], true);
      const server = createServer(peer => peer.once("data", data => {
        assert.equal(JSON.parse(data), "status");
        peer.end(JSON.stringify({ running: name !== "Failed" }) + "\n");
      }));
      server.listen(socket);
      await once(server, "listening");
      supervisors.push(server);
    }
    return await run({ dir, repo, env, ids, trees, start, state: () => readJson(stateFile),
      stateBytes: () => readFileSync(stateFile), worktrees: () => git(env, repo, "worktree", "list", "--porcelain"),
      blocks: () => readJson(join(dir, "blocks.json")),
      actions: () => {
        const path = join(state, "actions.jsonl");
        return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
      } });
  } finally {
    for (const launcher of launchers.reverse()) await stop(launcher);
    for (const server of supervisors) await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

const request = (name, where = {}) => ({ profile, name, task, ...where });
const label = (name, id) => `repo/${name} ${id}`;
const queued = "queued Queued after Predecessor: it starts in its checkout once rex-effort accept Predecessor";

function verifyState(f, names) {
  const { spawned, queue } = f.state();
  const events = readFileSync(join(f.dir, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const eventsFor = id => events.filter(event => event.block === id).map(event => event.event);
  assert.deepEqual(Object.keys(spawned).sort(), [f.ids.Predecessor, ...names.map(name => f.ids[name])].sort());
  for (const name of names) {
    const id = f.ids[name];
    const saved = spawned[id];
    assert.equal(saved.task, task);
    assert.equal(saved.profile, profile);
    assert.equal(saved.approved, true);
    assert.equal(saved.dir, join(f.trees, "repo-" + name.toLowerCase()));
    assert.equal(saved.base_commit, git(f.env, f.repo, "rev-parse", "HEAD"));
    assert.equal(git(f.env, saved.dir, "rev-parse", "HEAD"), saved.base_commit);
    assert.ok(readFileSync(saved.brief, "utf8").includes(task));
    assert.equal(f.blocks()[id].block.label, "repo/" + name);
    assert.deepEqual(eventsFor(id), ["block_created", "block_label_changed", "session_view_changed"]);
    assert.equal(f.actions().filter(row => row.action === "burst" && row.block === id).length, 1);
  }
  assert.deepEqual(queue.map(({ name, after, status }) => [name, after, status]), [["Queued", f.ids.Predecessor, "queued"]]);
  assert.equal(f.actions().filter(row => row.action === "queue" && row.name === "Queued").length, 1);
  assert.deepEqual(Object.keys(f.blocks()).sort(), [f.ids.Lead, f.ids.Predecessor, ...names.map(name => f.ids[name])].sort());
  assert.deepEqual(eventsFor(f.ids.Failed), ["block_created", "block_closed"]);
  assert.ok(existsSync(join(f.env.REX_EFFORT_STATE, "briefs", "Failed.md")));
  assert.ok(!existsSync(join(f.env.REX_EFFORT_STATE, "briefs", "Denied.md")));
  assert.ok(!f.actions().some(row => row.name === "Failed" || row.name === "Denied"));
  for (const name of ["failed", "denied", "queued"]) {
    assert.ok(!existsSync(join(f.trees, "repo-" + name)));
    assert.equal(git(f.env, f.repo, "branch", "--list", name), "");
  }
}

function traceCommand(path, args, detachedTracer = false, executable = process.execPath) {
  return ["strace", ...(detachedTracer ? ["-D"] : []), "-qq", "-ff", "-s", "4096",
    "-e", "trace=execve,execveat", "-o", path, executable, ...args];
}

function tracedExecutables(dir, prefix, firstPerPid = false) {
  const files = readdirSync(dir).filter(name => name.startsWith(prefix + "."));
  assert.ok(files.length, `No strace output for ${prefix}`);
  return files.flatMap(file => {
    // A process can exec several times, and strace also logs failed PATH lookups and threads.
    const lines = readFileSync(join(dir, file), "utf8").split("\n");
    const executions = lines.flatMap(line => {
      const match = /^(?:execve\(|execveat\([^,]+, )("(?:[^"\\]|\\.)*"), \[((?:"(?:[^"\\]|\\.)*"|[^"\]])*)\].*= 0$/.exec(line);
      if (!match) return [];
      const unquote = value => value.slice(1, -1).replace(/\\(["\\])/g, "$1");
      return [{ executable: unquote(match[1]), args: (match[2].match(/"(?:[^"\\]|\\.)*"/g) ?? []).map(unquote) }];
    });
    return firstPerPid ? executions.slice(0, 1) : executions;
  });
}

function cliProcesses(dir, prefix) {
  const totals = {};
  for (const { executable } of tracedExecutables(dir, prefix, true)) {
    const name = basename(executable);
    const key = executable === process.execPath ? "cli" : name.startsWith("git-") ? "git" : name;
    totals[key] = (totals[key] ?? 0) + 1;
  }
  assert.equal(totals.cli, 1);
  return totals;
}

function tracedCli(dir, prefix, entry = "rex-effort") {
  return tracedExecutables(dir, prefix).flatMap(({ executable, args }) => {
    const entryAt = args.findIndex(arg => arg.endsWith("/bin/" + entry) || arg === "bin/" + entry || arg === entry);
    if (entryAt >= 0) return [args.slice(entryAt + 1)];
    return basename(executable) === entry ? [args.slice(1)] : [];
  });
}

function bridgeProcesses(dir, prefix = "trace-bridge") {
  const commands = tracedCli(dir, prefix);
  const privateCommands = tracedCli(dir, prefix, "rex-effort-engine");
  assert.deepEqual(privateCommands, [["serve", "--connect"]], "The app starts exactly one private relay");
  const relay = privateCommands.length;
  const bursts = commands.filter(args => args[0] === "burst" || (args[0] === "-e" && args[2] === "burst"));
  const preflightCli = bursts.filter(args => args.includes("--check")).length;
  const mutationCli = bursts.length - preflightCli;
  const otherCli = commands.length - bursts.length;
  const counts = { relay, mutationCli, preflightCli, otherCli };
  const otherCommands = commands.filter(args => args[0] !== "serve").map(args => args[args[0] === "-e" ? 2 : 0]);
  assert.deepEqual(counts, { relay: 1, mutationCli: 0, preflightCli: 0, otherCli: 0 },
    `Connected app must use only its startup relay; traced command names: ${otherCommands.join(", ")}`);
  return counts;
}

async function cliCase(f, name, where, expected) {
  const argv = burstArgs(effort, request(name, where));
  const prefix = "trace-" + name;
  const args = [entry, ...argv];
  const [cmd, ...commandArgs] = trace ? traceCommand(join(f.dir, prefix), args) : [process.execPath, ...args];
  const child = spawn(cmd, commandArgs, { cwd: f.repo, env: f.env });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", data => { stdout += data; });
  child.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
  const [code, signal] = await once(child, "close");
  assert.equal(signal, null);
  assert.equal(code, typeof expected === "string" ? 0 : 1, stderr);
  if (typeof expected === "string") {
    assert.equal(stdout, expected + "\n");
    assert.equal(stderr, "");
  } else {
    assert.equal(stdout, "");
    assert.match(stderr, expected);
  }
  const safe = text => text.replaceAll(f.dir, "<fixture>").replaceAll(root, "<checkout>");
  return { code, stdout: safe(stdout), stderr: safe(stderr), ...(trace ? { processes: cliProcesses(f.dir, prefix) } : {}) };
}

async function cliTests() {
  return withFixture(async f => {
    const results = {
      success: await cliCase(f, "Cold", {}, label("Cold", f.ids.Cold)),
      queued: await cliCase(f, "Queued", { after: f.ids.Predecessor }, queued),
      denied: await cliCase(f, "Denied", { dir: f.repo }, denied),
      failed: await cliCase(f, "Failed", {}, failed),
    };
    verifyState(f, ["Cold"]);
    return results;
  });
}

async function post(url, method, ...args) {
  const res = await fetch(url + "/bridge/" + method, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args),
    signal: AbortSignal.timeout(20_000),
  });
  return { status: res.status, body: await res.json() };
}

async function mixedVersionTests() {
  const standalone = await withFixture(async f => {
    const cold = await cliCase(f, "Cold", {}, label("Cold", f.ids.Cold));
    const waiting = await cliCase(f, "Queued", { after: f.ids.Predecessor }, queued);
    return { cold: cold.stdout.trim().replace(f.ids.Cold, "<block>"), queued: waiting.stdout.trim() };
  });
  return withFixture(async f => {
    const requests = [];
    const peers = new Set();
    const legacyHost = createServer(peer => {
      peers.add(peer);
      peer.once("close", () => peers.delete(peer));
      peer.on("error", () => peer.destroy());
      peer.write('{"link":"up","engine":"typescript"}\n');
      createInterface({ input: peer }).on("line", line => {
        const message = JSON.parse(line);
        requests.push(message.op);
        if (message.op === "ping") {
          peer.write(JSON.stringify({ id: message.id, result: {
            runtime: "typescript", protocol: { version: 1, operations: ["board"] },
          } }) + "\n");
        } else peer.end();
      });
    });
    legacyHost.listen(join(f.env.REX_EFFORT_STATE, "serve.sock"));
    await once(legacyHost, "listening");
    const bridge = f.start([worker], true);
    try {
      const [port] = await once(bridge.child, "message", { signal: AbortSignal.timeout(10_000) });
      const url = "http://127.0.0.1:" + port;
      const cold = await post(url, "burst", effort, request("Cold", { requestId: "legacy-cold" }));
      const waiting = await post(url, "burst", effort, request("Queued", { after: f.ids.Predecessor, requestId: "legacy-queued" }));
      assert.deepEqual(cold, { status: 200, body: label("Cold", f.ids.Cold) });
      assert.equal(cold.body.replace(f.ids.Cold, "<block>"), standalone.cold);
      assert.deepEqual(waiting, { status: 200, body: standalone.queued });
      assert.ok(requests.length >= 2 && requests.every(op => op === "ping"), "only identification and negotiation reach the old host");

      const { spawned, queue } = f.state();
      assert.deepEqual(Object.keys(spawned).sort(), [f.ids.Cold, f.ids.Predecessor].sort());
      assert.equal(spawned[f.ids.Cold].task, task);
      assert.equal(spawned[f.ids.Cold].dir, join(f.trees, "repo-cold"));
      assert.deepEqual(queue.map(row => [row.name, row.after, row.status]), [["Queued", f.ids.Predecessor, "queued"]]);
      assert.ok(!existsSync(join(f.trees, "repo-queued")));
      const actions = f.actions();
      assert.equal(actions.filter(row => row.action === "burst" && row.block === f.ids.Cold).length, 1);
      assert.equal(actions.filter(row => row.action === "queue" && row.name === "Queued").length, 1);
      const events = readFileSync(join(f.dir, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
      assert.deepEqual(events.filter(row => row.event === "block_created").map(row => row.block), [f.ids.Cold]);
      await stop(bridge);
      if (trace) {
        const launches = tracedCli(f.dir, "trace-bridge")
          .filter(args => args[0] === "-e" && args[1] === effort && args[2] === "burst");
        assert.equal(launches.length, 2, "one direct CLI invocation per legacy launch request");
        for (const name of ["Cold", "Queued"])
          assert.equal(launches.filter(args => args.some((arg, i) => arg === "--name" && args[i + 1] === name)).length, 1);
      }
      return { protocol: 1, advertisedOperations: ["board"], typedMutations: 0, intermediaryCli: trace ? 2 : null,
        immediate: "one block", queued: "one entry", stdoutParity: true };
    } finally {
      await stop(bridge);
      for (const peer of peers) peer.destroy();
      await new Promise(resolve => legacyHost.close(resolve));
    }
  });
}

async function waitForFixtureBoard(socket, block) {
  const client = serveLink({
    start: () => createConnection(socket), engine: "typescript", onState: () => {}, onEvent: () => {},
    retryMs: 40, timeoutMs: 1000,
  });
  client.start();
  try {
    await eventual(async () => {
      if (!client.up()) return false;
      const board = await client.requestEngine("board", { effort }).catch(() => null);
      return board?.blocks.some(row => row.id === block);
    }, "fixture daemon's first typed Board");
  } finally { client.stop(); }
}

// Timestamp form submit and the first animation frame with rendered matching DOM on the browser's clock.
// The two confirmations are independent: a layout event may make a block visible before settlement completes.
async function observeSubmit(page, toast, description, row, name) {
  await page.evaluate(({ toast, description, row, name }) => {
    window.burstTiming = {};
    document.querySelector("#burst-task").form.addEventListener("submit", () => {
      const start = performance.now();
      const result = window.burstTiming;
      const visible = element => element.getClientRects().length && getComputedStyle(element).visibility === "visible";
      const matches = text => typeof description === "string" ? text === description : description.test(text);
      // toast null: a refusal stays in the dialog as an alert, not a toast (EFT-288).
      const toastShown = () => toast === null
        ? [...document.querySelectorAll('[role="dialog"] [role="alert"]')].some(element => visible(element) && matches(element.textContent))
        : [...document.querySelectorAll('[data-slot="toast-title"]')].some(element => {
        if (element.textContent !== toast || !visible(element)) return false;
        const text = element.closest("[data-position][data-type]")?.querySelector('[data-slot="toast-description"]')?.textContent ?? "";
        return typeof description === "string" ? text === description : description.test(text);
      });
      const rowShown = () => [...document.querySelectorAll(row)].some(element => element.textContent === name && visible(element));
      function frame() {
        const ms = performance.now() - start;
        if (result.toastMs === undefined && toastShown()) result.toastMs = ms;
        if (row && result.rowMs === undefined && rowShown()) result.rowMs = ms;
        if (ms < 15_000 && (result.toastMs === undefined || (row && result.rowMs === undefined))) requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }, { once: true, capture: true });
  }, { toast, description, row, name });
}

async function browserTests(browser) {
  return withFixture(async f => {
    // Own the daemon explicitly so fixture teardown can always stop it. The bridge still uses its real --connect relay.
    const startupAt = performance.now();
    const daemon = f.start([entry, "serve", "--daemon"]);
    // Have the daemon report readiness through its public socket before the bridge can try auto-starting one.
    const socket = join(f.env.REX_EFFORT_STATE, "serve.sock");
    const deadline = Date.now() + 5000;
    while (!existsSync(socket) && daemon.child.exitCode === null && Date.now() < deadline)
      await delay(20);
    assert.ok(existsSync(socket), daemon.stderr());
    if (trace) await waitForFixtureBoard(socket, f.ids.Predecessor);
    const bridgeAt = performance.now();
    const bridge = f.start([worker], true);
    const [port] = await once(bridge.child, "message", { signal: AbortSignal.timeout(10_000) });
    const bridgeListenMs = performance.now() - bridgeAt;
    const url = "http://127.0.0.1:" + port;
    let board = await post(url, "board", effort);
    for (let tries = 0; board.status === 202 && tries < 100; tries++) {
      await delay(50);
      board = await post(url, "board", effort);
    }
    assert.equal(board.status, 200, JSON.stringify(board.body));
    assert.ok(board.body.blocks.some(block => block.id === f.ids.Predecessor), JSON.stringify(board.body.blocks));
    const startup = { daemonSocketMs: bridgeAt - startupAt, bridgeListenMs, boardAvailableMs: performance.now() - startupAt };
    for (const options of [{ profile, repo: f.repo }, { profile, after: f.ids.Predecessor },
      { profile, repo: f.repo, skills: ["./missing-fixture-skill"] }]) {
      const expected = spawnSync(process.execPath, [entry, ...burstCheckArgs(effort, options)], {
        cwd: f.repo, env: f.env, encoding: "utf8", timeout: 5000,
      });
      assert.ifError(expected.error);
      const response = await post(url, "burstCheck", effort, options);
      if (expected.status === 0) {
        assert.equal(response.status, 200, JSON.stringify(response.body));
        assert.deepEqual(response.body, JSON.parse(expected.stdout));
      } else {
        assert.equal(response.status, 500);
        assert.equal(response.body.error, expected.stderr.trim());
      }
    }
    const invalid = await post(url, "burstCheck", "../fixture.json", { profile });
    assert.equal(invalid.status, 500);
    assert.match(invalid.body.error, /effort: a name, not a path/);
    const context = await browser.newContext({ reducedMotion: "reduce" });
    if (confirmation) await context.addInitScript(effortName => {
      const Source = window.EventSource;
      window.EventSource = class extends Source {
        set onmessage(callback) {
          super.onmessage = event => {
            const update = JSON.parse(event.data);
            const target = update.patch?.effort || update.effort;
            if (window.dropConfirmationUpdates && target === effortName) return;
            callback(event);
          };
        }
      };
    }, effort);
    await context.route("**/*", route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
    try {
      const page = await context.newPage();
      const errors = [];
      const submitted = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", req => {
        if (req.url() === url + "/bridge/burst" && req.method() === "POST")
          submitted.push(req.postDataJSON()[1]);
      });
      page.setDefaultTimeout(15_000);
      await page.goto(url + "/local/" + effort + "/");
      const dialog = page.getByRole("dialog", { name: "Start a burst" });
      const open = async name => {
        await page.getByRole("button", { name: "Burst", exact: true }).click();
        await dialog.getByLabel("Task", { exact: true }).fill(task);
        await dialog.getByLabel("Name", { exact: true }).fill(name);
      };
      // The dialog's pickers are Base UI selects: open one and click the option.
      const pick = async (label, option) => {
        await dialog.getByRole("combobox", { name: label, exact: true }).click();
        await page.getByRole("option", { name: option, exact: true }).click();
      };
      const waitForCall = method => page.waitForResponse(r =>
        r.url() === url + "/bridge/" + method && r.request().method() === "POST");
      if (confirmation) {
        const launchUrl = url + "/bridge/burst", boardUrl = url + "/bridge/board";
        const observations = () => page.evaluate(key => Object.keys(localStorage).filter(name => name.startsWith(key))
          .map(name => JSON.parse(localStorage.getItem(name))).sort((a, b) => a.submittedAt - b.submittedAt), BURST_CONFIRMATION_PREFIX);
        const incidents = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{"incidents":[]}').incidents, INCIDENT_STORAGE_KEY);
        const stale = () => incidents().then(rows => rows.find(item => item.code === "ui.stale-view"));
        const launch = async (name, after) => {
          await open(name);
          if (after) await pick("Run", `After ${Object.keys(f.ids).find(n => f.ids[n] === after)} is accepted`);
          const [response] = await Promise.all([
            waitForCall("burst"), dialog.getByRole("button", { name: after ? "Approve and queue" : "Start burst", exact: true }).click(),
          ]);
          assert.equal(response.status(), 200);
          const result = await response.json();
          await dialog.waitFor({ state: "hidden" });
          return result;
        };
        let releaseBoard;
        const recoveryRead = new Promise(resolve => { releaseBoard = resolve; });
        await page.route(boardUrl, async route => {
          if (!(await stale())) return route.fulfill({ json: board.body });
          await recoveryRead;
          await route.continue();
        });
        try {
          await page.evaluate(() => { window.dropConfirmationUpdates = true; });
          const result = await launch("Cold");
          assert.equal(result.phase, "started");
          await page.getByText("Burst started", { exact: true }).waitFor();
          const incident = await eventual(stale, "one stale-view incident after a dropped Board patch");
          assert.equal(incident.cause, "not_in_board");
          assert.equal(incident.phase, "started");
          assert.equal((await observations())[0].status, "unconfirmed");
          assert.ok(f.state().spawned[result.block]);
          assert.equal(await page.getByRole("main").getByRole("link", { name: "Cold", exact: true }).count(), 0);
          releaseBoard();
          await page.getByRole("main").getByRole("link", { name: "Cold", exact: true }).waitFor();
          const recovered = await eventual(async () => (await incidents()).find(item => item.code === "ui.recovered"), "late recovery recorded");
          assert.equal(recovered.correlation, incident.correlation);
          assert.deepEqual((await incidents()).filter(item => item.code.startsWith("ui.")).map(item => [item.code, item.count]),
            [["ui.recovered", 1], ["ui.stale-view", 1]]);
          const [saved] = await observations();
          assert.equal(saved.id, incident.correlation);
          assert.equal(saved.status, "confirmed");
          assert.ok(saved.recoveredAt && saved.elapsedMs >= 5000);
          const kept = JSON.stringify([saved, incident, recovered]);
          for (const forbidden of [result.requestId, result.block, effort, f.repo, task])
            assert.ok(!kept.includes(forbidden), "timing projection and incident contain no operation details");
        } finally { releaseBoard(); }
        await page.unroute(boardUrl);
        await page.evaluate(() => { window.dropConfirmationUpdates = false; });
        // A response slower than the incident threshold is still pending. The exact queued row can arrive first.
        await page.route(launchUrl, async route => {
          const response = await route.fetch();
          await delay(5600);
          await route.fulfill({ response });
        });
        assert.equal((await launch("Queued", f.ids.Predecessor)).phase, "queued");
        await page.getByText("Burst submitted", { exact: true }).waitFor();
        await page.locator('[data-checkout-plan="queued"]').getByText("Queued", { exact: true }).first().waitFor();
        const queuedMetric = await eventual(async () => (await observations()).find(item => item.phase === "queued" && item.status === "confirmed"),
          "slow queue confirmation");
        assert.ok(queuedMetric.elapsedMs >= 5600);
        assert.equal(queuedMetric.recoveredAt, null);
        // Give another full confirmation window to catch a late notification false positive.
        await delay(5200);
        assert.deepEqual((await incidents()).filter(item => item.code.startsWith("ui.")).map(item => item.code),
          ["ui.recovered", "ui.stale-view"]);

        await page.unroute(launchUrl);
        const hideToast = await page.addStyleTag({ content: '[data-slot="toast-viewport"] { visibility: hidden !important; }' });
        assert.equal((await launch("Feedback", f.ids.Predecessor)).phase, "queued");
        const missedFeedback = await eventual(async () => (await incidents()).find(item => item.code === "ui.notification-failed"),
          "a rendered Board with missing notification");
        await hideToast.evaluate(element => element.remove());
        assert.equal(missedFeedback.cause, "notification_missing");
        assert.equal((await observations()).find(item => item.id === missedFeedback.correlation).status, "confirmed");

        await page.route(boardUrl, route => route.fulfill({ json: board.body }));
        await page.evaluate(() => { window.dropConfirmationUpdates = true; });
        const withdrawn = await launch("Withdrawn", f.ids.Predecessor);
        assert.equal(withdrawn.phase, "queued");
        const withdrawnMetric = (await observations()).at(-1);
        const departed = await post(url, "reviewAction", effort, {
          op: "queue.cancel", name: withdrawn.name, expectedQueueId: withdrawn.queueId,
        });
        assert.equal(departed.status, 200, JSON.stringify(departed));
        assert.equal(f.state().queue.some(item => item.request_id === withdrawn.requestId), false);
        const lookup = await waitForCall("operationLookup");
        assert.equal((await lookup.json()).result.phase, "uncertain");
        await eventual(async () => (await observations()).find(item => item.id === withdrawnMetric.id)?.status === "unknown",
          "host no longer confirms the exact queue");
        assert.equal((await incidents()).some(item => item.correlation === withdrawnMetric.id), false);

        const exclude = async (name, action) => {
          await page.evaluate(() => { window.dropConfirmationUpdates = true; });
          assert.equal((await launch(name, f.ids.Predecessor)).phase, "queued");
          const current = (await observations()).at(-1);
          assert.equal(current.status, "pending");
          await action();
          await eventual(async () => (await observations()).find(item => item.id === current.id)?.status === "excluded", name);
        };
        await exclude("Background", () => page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
          document.dispatchEvent(new Event("visibilitychange"));
          delete document.visibilityState;
        }));
        await exclude("Sleep", () => page.evaluate(() => {
          const clock = Date.now;
          Date.now = () => clock() + 4000;
          setTimeout(() => { Date.now = clock; }, 600);
        }));
        await delay(700);
        await exclude("Navigation", () => page.getByRole("main").getByRole("link", { name: "Predecessor", exact: true }).click());
        assert.equal((await observations()).filter(item => item.status === "excluded").length, 3);
        assert.equal((await incidents()).filter(item => item.code === "ui.stale-view").length, 1);
        assert.deepEqual(errors, []);
        return {
          droppedPatchIncidents: 1, lateRecovery: true, slowQueueIncidents: 0, notificationFailure: true,
          withdrawnQueueIncidents: 0, excludedObservations: 3,
        };
      }
      if (clientRecovery) {
        const launchUrl = url + "/bridge/burst";
        const boardUrl = url + "/bridge/board";
        const showDialog = () => page.getByRole("button", { name: "Burst", exact: true }).click();
        const submit = () => dialog.getByRole("button", { name: "Start burst", exact: true }).click();
        const stored = () => page.evaluate(key => localStorage.getItem(key), burstRequestKey(effort));
        const pending = page.getByRole("region", { name: "Pending burst request" });
        // Send the first launch to the real fixture host and drop the browser's acknowledgement.
        let hostReply;
        await page.route(launchUrl, route => {
          // The test process forwards the request so navigation cannot cancel the host-side fetch.
          hostReply = post(url, "burst", ...route.request().postDataJSON()).catch(error => ({ status: 0, body: { error: String(error) } }));
          return route.abort();
        });
        await open("Cold");
        const [sent] = await Promise.all([page.waitForRequest(launchUrl), submit()]);
        const requestId = sent.postDataJSON()[1].requestId;
        assert.equal(await stored(), requestId);
        assert.ok(hostReply, "the original browser request reached the fixture relay");
        // A browser restart can coincide with the Board being unavailable, even with a saved receipt.
        await page.route(boardUrl, route => route.fulfill({ status: 503, json: { error: "Fixture Board unavailable" } }));
        await page.reload();
        await page.getByRole("main").getByText("Fixture Board unavailable", { exact: true }).waitFor();
        await pending.getByRole("status").filter({ hasText: requestId }).waitFor();
        assert.equal(await stored(), requestId);

        const recovered = (await hostReply).body;
        assert.equal(recovered.block, f.ids.Cold, JSON.stringify(recovered));
        const [lookedUp] = await Promise.all([
          waitForCall("operationLookup"), pending.getByRole("button", { name: "Check request" }).click(),
        ]);
        assert.deepEqual(lookedUp.request().postDataJSON(), [effort, requestId]);
        await pending.waitFor({ state: "hidden" });
        assert.equal(await stored(), null);

        await page.unroute(launchUrl);
        await page.unroute(boardUrl);
        await page.reload();
        await open("Lost");
        const [lost] = await Promise.all([waitForCall("burst"), submit()]);
        const ambiguous = await lost.json();
        assert.equal(ambiguous.phase, "uncertain");
        await dialog.getByRole("status").filter({ hasText: ambiguous.requestId }).waitFor();
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await showDialog();
        await dialog.getByRole("status").filter({ hasText: ambiguous.requestId }).waitFor();
        await dialog.getByLabel("Task", { exact: true }).fill(task);
        assert.ok(await dialog.getByRole("button", { name: "Start burst", exact: true }).isDisabled());
        assert.equal(await stored(), ambiguous.requestId);
        await page.route(url + "/bridge/portfolio", async route => {
          const response = await route.fetch();
          const rows = await response.json();
          await route.fulfill({ response, json: rows.map(row => row.name === effort ? { ...row, live: false } : row) });
        });
        await page.reload();
        await page.getByRole("heading", { name: "Session gone" }).waitFor();
        await pending.getByRole("status").filter({ hasText: ambiguous.requestId }).waitFor();
        const [closedLookup] = await Promise.all([
          waitForCall("operationLookup"), pending.getByRole("button", { name: "Check request" }).click(),
        ]);
        assert.deepEqual(closedLookup.request().postDataJSON(), [effort, ambiguous.requestId]);
        const evidence = await closedLookup.json();
        const checkout = join(f.trees, "repo-lost");
        assert.equal(evidence.result.phase, "uncertain");
        assert.equal(evidence.resources.block, undefined);
        assert.equal(evidence.resources.checkout, checkout);
        await pending.getByRole("status").getByText(`Checkout to inspect ${checkout}`, { exact: true }).waitFor();
        assert.equal(await stored(), ambiguous.requestId, "only the request ID is persisted");
        await pending.getByRole("button", { name: "Dismiss after checking" }).click();
        await pending.waitFor({ state: "hidden" });
        assert.equal(await stored(), null);
        assert.deepEqual(submitted.map(req => req.requestId), [requestId, ambiguous.requestId]);
        assert.deepEqual(errors, []);
        return { rendererReloadWithoutBoard: recovered.phase, acknowledgedWithoutRetry: true, closedEffortLookup: true, explicitDismissal: true };
      }
      const submit = async ({ name, button = "Start burst", toast, description, row, phase }) => {
        await observeSubmit(page, toast, description, row, name);
        const [response] = await Promise.all([
          waitForCall("burst"),
          dialog.getByRole("button", { name: button, exact: true }).click(),
        ]);
        assert.equal(response.status(), 200, await response.text());
        const body = await response.json();
        assert.equal(body.phase, phase, JSON.stringify(body));
        assert.equal(body.requestId, response.request().postDataJSON()[1].requestId);
        await response.finished();
        const responseMs = response.request().timing().responseEnd;
        assert.ok(responseMs >= 0, "Chromium did not report the response timing");
        if (typeof description === "string") assert.equal(burstResultLine(body), description);
        else assert.match(body.message, description);
        await (toast === null ? dialog.getByRole("alert").filter({ hasText: description })
          : page.locator('[data-slot="toast-description"]').filter({ hasText: description })).waitFor();
        await page.waitForFunction(wantsRow => window.burstTiming.toastMs !== undefined
          && (!wantsRow || window.burstTiming.rowMs !== undefined), Boolean(row));
        return { responseMs, ...await page.evaluate(() => window.burstTiming) };
      };
      const measurements = { startup };
      for (const [key, name] of [["cold", "Cold"], ["warm", "Warm"]]) {
        await open(name);
        measurements[key] = await submit({ name, toast: "Burst started", description: label(name, f.ids[name]), phase: "started",
          row: '[data-slot="settings-row"] a' });
        await dialog.waitFor({ state: "hidden" });
      }

      await open("Queued");
      await pick("Run", "After Predecessor is accepted");
      measurements.queued = await submit({ name: "Queued", button: "Approve and queue", toast: "Burst submitted", description: queued, phase: "queued",
        row: '[data-checkout-plan="queued"] span.font-medium' });
      await dialog.waitFor({ state: "hidden" });

      await open("Denied");
      await pick("Checkout", "Use another directory");
      await dialog.getByLabel("Directory path").fill(f.repo);
      await dialog.getByText(deniedInApp).waitFor();
      assert.ok(await dialog.getByRole("button", { name: "Start burst", exact: true }).isDisabled());
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      const deniedAt = performance.now();
      const direct = await post(url, "burst", effort, request("Denied", { dir: f.repo }));
      measurements.denied = { responseMs: performance.now() - deniedAt };
      assert.equal(direct.status, 200);
      assert.equal(direct.body.phase, "failed");
      assert.match(direct.body.message, deniedInApp);
      assert.doesNotMatch(direct.body.message, /\s--[a-z]/);

      await open("Failed");
      measurements.failed = await submit({ name: "Failed", toast: null, description: failed, phase: "failed" });
      assert.ok(await dialog.isVisible());
      // The reason stays in the dialog until dismissed.
      await dialog.getByRole("alert").getByRole("button", { name: "Dismiss" }).click();
      await dialog.getByRole("alert").waitFor({ state: "hidden" });
      assert.equal(await dialog.getByLabel("Task", { exact: true }).inputValue(), task);
      assert.deepEqual(errors, []);
      const ids = submitted.map(req => req.requestId);
      assert.equal(new Set(ids).size, 4);
      assert.ok(ids.every(id => /^[a-f0-9]{32}$/.test(id)));
      assert.deepEqual(submitted.map(({ requestId, ...req }) => req), [request("Cold"), request("Warm"), request("Queued", { after: f.ids.Predecessor }), request("Failed")]);
      verifyState(f, ["Cold", "Warm"]);
      if (!trace) return measurements;
    } finally {
      await context.close();
    }
    await stop(bridge);
    return bridgeProcesses(f.dir);
  });
}

async function verifyDesktopRecovery(page, dialog, f, socket, connectedCounts) {
  await page.getByRole("button", { name: "Burst", exact: true }).click();
  await dialog.getByLabel("Task", { exact: true }).fill(task);
  await dialog.getByLabel("Name", { exact: true }).fill("Lost");
  await dialog.getByRole("button", { name: "Start burst", exact: true }).click();
  const saved = () => page.evaluate(key => localStorage.getItem(key), burstRequestKey(effort));
  const requestId = await eventual(saved, "the renderer saves the first request");
  await eventual(() => f.blocks()[f.ids.Lost], "Rex creates the block before losing its acknowledgement");
  await dialog.getByRole("status").filter({ hasText: requestId }).waitFor();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.reload();
  const pending = page.getByRole("region", { name: "Pending burst request" });
  await pending.getByRole("status").filter({ hasText: requestId }).waitFor();
  assert.equal(await saved(), requestId);

  // Verify the owner stays identified when the fixture drops only its Rex link.
  const owner = serveLink({ start: () => createConnection(socket), engine: "typescript", onState() {}, onEvent() {} });
  owner.start();
  try {
    await eventual(owner.up, "connected Rex fixture");
    await eventual(async () => (await owner.requestEngine("operation.lookup", { effort, requestId }))?.result.phase === "uncertain",
      "the original request records uncertainty");
    const linkPidFile = join(f.dir, "rex-link.pid");
    const pid = await eventual(() => existsSync(linkPidFile) && Number(readFileSync(linkPidFile, "utf8")), "the fixture's Rex link process");
    assert.ok(Number.isSafeInteger(pid) && pid > 0);
    // Prevent reconnects before ending this exact fixture process.
    writeFileSync(join(f.dir, "rex-link-offline"), "");
    process.kill(pid, "SIGTERM");
    await eventual(() => owner.ready("operation.lookup") && !owner.up(), "live engine with Rex disconnected");
    const receipt = await page.evaluate(([name, id]) => window.rexEffort.operationLookup(name, id), [effort, requestId]);
    assert.equal(receipt?.result.requestId, requestId);
    assert.equal(receipt?.result.phase, "uncertain");
    assert.equal(receipt.resources?.checkout, join(f.trees, "repo-lost"));
    await pending.getByRole("button", { name: "Check request" }).click();
    await pending.getByText("Checkout to inspect", { exact: false }).waitFor();
    assert.equal(await saved(), requestId, "uncertainty keeps the original request available");
    const events = readFileSync(join(f.dir, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(events.filter(e => e.event === "block_created" && e.block === f.ids.Lost).length, 1);
    assert.equal(tracedCli(f.dir, "trace-desktop").filter(args => args[0] === "burst" || args[2] === "burst").length, 0);
    return { ...connectedCounts, rendererReloadPreservedRequest: true, lookupWithRexDown: true, uncertainRexCreations: 1 };
  } finally { owner.stop(); }
}

async function desktopTests(executable) {
  const resources = join(dirname(executable), "resources");
  const packagedEntry = join(resources, "bin/rex-effort");
  assert.ok(existsSync(packagedEntry), "The packaged resources must include bin/rex-effort");
  return withFixture(async f => {
    if (desktopRecovery) writeFileSync(join(f.dir, "rex-link-control"), "");
    const daemon = f.start([packagedEntry, "serve", "--daemon"], false, "trace-daemon");
    const socket = join(f.env.REX_EFFORT_STATE, "serve.sock");
    await eventual(() => existsSync(socket), "owned serve daemon socket");
    await waitForFixtureBoard(socket, f.ids.Predecessor);
    const port = createServer().listen(0, "127.0.0.1");
    await once(port, "listening");
    const httpPort = port.address().port;
    await new Promise(resolve => port.close(resolve));

    const tracePrefix = "trace-desktop";
    const traceRun = join(f.dir, "trace-electron");
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    const traceArgs = traceCommand(join(f.dir, tracePrefix), [], true, executable);
    writeFileSync(traceRun, `#!/bin/sh\nexec ${traceArgs.map(quote).join(" ")} "$@"\n`, { mode: 0o700 });
    const app = await _electron.launch({ executablePath: traceRun, args: ["--disable-gpu"], cwd: f.repo, env: {
      ...f.env, DISPLAY: process.env.DISPLAY ?? "", XAUTHORITY: process.env.XAUTHORITY ?? "",
      REX_EFFORT_USER_DATA: join(f.dir, "app-data"), REX_EFFORT_HTTP_PORT: String(httpPort),
    } });
    let electron, recoveryEvidence, ownerSurvivedQuit;
    try {
      electron = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, version: process.versions.electron }));
      assert.equal(electron.packaged, true, "The runner requires a packaged desktop, not Electron pointed at a checkout");
      assert.equal(realpathSync(await app.evaluate(() => process.resourcesPath)), realpathSync(resources));
      const page = await app.firstWindow();
      const errors = [];
      const browserBridge = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        const url = new URL(request.url());
        if (["http:", "https:"].includes(url.protocol) && url.pathname.startsWith("/bridge/")) browserBridge.push(url.pathname);
      });
      page.setDefaultTimeout(20_000);
      assert.equal(new URL(page.url()).protocol, "file:");
      await page.waitForFunction(() => typeof window.rexEffort?.burst === "function");
      await page.evaluate(name => { window.location.hash = "/local/" + encodeURIComponent(name) + "/"; }, effort);
      await page.getByRole("main").getByRole("link", { name: "Predecessor", exact: true }).waitFor();
      const dialog = page.getByRole("dialog", { name: "Start a burst" });
      await page.getByRole("button", { name: "Burst", exact: true }).click();
      await dialog.getByLabel("Task", { exact: true }).fill(task);
      await dialog.getByLabel("Name", { exact: true }).fill("Cold");
      await dialog.getByRole("button", { name: "Start burst", exact: true }).click();
      await page.getByText("Burst started", { exact: true }).waitFor();
      await page.getByRole("main").getByRole("link", { name: "Cold", exact: true }).waitFor();
      await dialog.waitFor({ state: "hidden" });
      const launched = f.state().spawned[f.ids.Cold];
      assert.ok(launched && /^[a-f0-9]{32}$/.test(launched.request_id));
      assert.equal(launched.task, task);
      assert.equal(launched.dir, join(f.trees, "repo-cold"));
      assert.deepEqual(f.actions().filter(row => row.action === "burst").map(row => row.block), [f.ids.Cold]);
      if (desktopRecovery) recoveryEvidence = await verifyDesktopRecovery(page, dialog, f, socket, bridgeProcesses(f.dir, tracePrefix));
      assert.deepEqual(browserBridge, []);
      assert.deepEqual(errors, []);
    } finally {
      await app.close();
      ownerSurvivedQuit = daemon.child.exitCode === null && daemon.child.signalCode === null && existsSync(socket);
      await stop(daemon);
    }
    assert.equal(ownerSurvivedQuit, true, "closing the desktop leaves the owned engine running");
    const engineCommands = tracedCli(f.dir, "trace-daemon");
    assert.deepEqual(engineCommands, [["serve", "--daemon"]], "The owned daemon must not invoke another CLI during the burst");
    return { transport: "electron-preload-ipc", ...electron, launches: 1, visibleConfirmation: true,
      daemonBootstrap: engineCommands.length, ownerSurvivedQuit,
      ...(recoveryEvidence ?? bridgeProcesses(f.dir, tracePrefix)) };
  });
}

async function livePackageUpgradeTests() {
  const previous = process.env.EFFORT_PREVIOUS_RESOURCES;
  const candidate = process.env.EFFORT_CANDIDATE_RESOURCES;
  assert.ok(previous && candidate, "Supply EFFORT_PREVIOUS_RESOURCES and EFFORT_CANDIDATE_RESOURCES");
  return withFixture(async f => {
    const installed = join(f.dir, "Resources");
    const incoming = join(f.dir, "Incoming");
    cpSync(previous, installed, { recursive: true, verbatimSymlinks: true });
    cpSync(candidate, incoming, { recursive: true, verbatimSymlinks: true });
    const entry = join(installed, "bin/rex-effort");
    const daemon = f.start([entry, "serve", "--daemon"]);
    const socket = join(f.env.REX_EFFORT_STATE, "serve.sock");
    const connection = start => serveLink({
      start, engine: "typescript", onEvent() {}, onState() {}, retryMs: 50,
    });
    const earlier = connection(() => createConnection(socket));
    let upgraded;
    try {
      earlier.start();
      await eventual(earlier.up, "previous packaged daemon");
      const before = await earlier.request("ping", {});
      assert.equal(before.pid, daemon.child.pid);
      assert.ok((await earlier.requestEngine("burst.check", { effort, profile, name: "Cold" })).skills);
      earlier.stop();

      renameSync(installed, installed + ".previous");
      renameSync(incoming, installed);
      upgraded = connection(() => spawn(process.execPath, [entry, "serve", "--connect"], {
        cwd: f.repo, env: f.env, stdio: ["pipe", "pipe", "inherit"],
      }));
      upgraded.start();
      await eventual(upgraded.up, "new relay connected to the retained daemon");
      const after = await upgraded.request("ping", {});
      assert.equal(after.pid, before.pid, "the package swap must keep the previous daemon");
      assert.ok((await upgraded.requestEngine("settings.global", {})).length > 0);
      assert.ok((await upgraded.requestEngine("burst.check", { effort, profile, name: "Cold" })).skills);
      const requestId = "package-upgrade";
      const receipt = await upgraded.requestEngine("burst.create", { effort, ...request("Cold"), requestId });
      assert.equal(receipt.phase, "started");
      assert.equal(receipt.block, f.ids.Cold);
      assert.equal(f.state().spawned[f.ids.Cold].request_id, requestId);
      assert.equal(f.actions().filter(row => row.action === "burst").length, 1);
      return { retainedDaemon: true, newRelay: true, settingsRead: true, preflight: true, visibleState: true, creationAttempts: 1 };
    } finally {
      earlier.stop();
      upgraded?.stop();
      await stop(daemon);
    }
  });
}

async function recoveryTests() {
  return withFixture(async f => {
    const socket = join(f.env.REX_EFFORT_STATE, "serve.sock");
    const clients = [];
    const connect = async () => {
      const link = serveLink({
        start: () => createConnection(socket), engine: "typescript", onEvent() {}, onState() {}, retryMs: 50,
      });
      clients.push(link);
      link.start();
      await eventual(link.up, "the engine link");
      return link;
    };
    const submit = (link, name, where = {}) => link.requestEngine("burst.create",
      { effort, requestId: "recovery-" + name, ...request(name, where) });
    const lookup = (link, name) => link.requestEngine("operation.lookup", { effort, requestId: "recovery-" + name });
    const journal = name => join(f.env.REX_EFFORT_STATE, "burst-receipts", "recovery-" + name + ".json");
    try {
      const daemon = f.start([entry, "serve", "--daemon"]);
      await eventual(() => existsSync(socket), "the daemon socket");
      const leaving = await connect();
      const first = submit(leaving, "Cold").catch(() => null);
      await eventual(() => f.blocks()[f.ids.Cold], "Rex creates Cold");
      leaving.stop();
      assert.equal(await first, null, "the first client missed confirmation");
      const observing = await connect();
      const finished = await eventual(async () => {
        const lookedUp = await lookup(observing, "Cold");
        return lookedUp?.result.phase === "started" && lookedUp;
      }, "the other client observes a completed launch");
      assert.equal(finished.result.block, f.ids.Cold);

      const interrupted = submit(observing, "Warm").catch(() => null);
      await eventual(() => existsSync(journal("Warm")) && readJson(journal("Warm")).resources?.block === f.ids.Warm,
        "the request records Warm's exact Rex ID");
      daemon.child.kill("SIGKILL");
      await daemon.done;
      observing.stop();
      assert.equal(await interrupted, null);
      f.start([entry, "serve", "--daemon"]);
      const restarted = await connect();
      const uncertain = await lookup(restarted, "Warm");
      assert.equal(uncertain.result.phase, "uncertain");
      assert.equal(uncertain.evidence.rexBlock, "present");
      assert.equal(uncertain.resources.block, f.ids.Warm);
      assert.equal((await submit(restarted, "Warm")).phase, "uncertain");

      const lost = await submit(restarted, "Lost");
      assert.equal(lost.phase, "uncertain");
      assert.equal((await submit(restarted, "Lost")).phase, "uncertain");
      assert.ok(f.blocks()[f.ids.Lost], "Rex made Lost before the command reported a failure");
      // Rex serializes an empty metadata-only snapshot as an empty Lua table.
      assert.equal((await lookup(restarted, "Warm")).evidence.rexBlock, "present");

      const checkout = await submit(restarted, "BadCheckout", { repo: join(f.dir, "missing-checkout") });
      assert.equal(checkout.phase, "failed");
      const harness = await submit(restarted, "Failed");
      assert.equal(harness.phase, "failed");
      assert.match(harness.message, failed);
      assert.equal(f.blocks()[f.ids.Failed], undefined);
      for (const name of ["Cold", "Warm", "Lost", "Lead", "Predecessor"]) assert.ok(f.blocks()[f.ids[name]]);
      const events = readFileSync(join(f.dir, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
      for (const name of ["Cold", "Warm", "Lost", "Failed"])
        assert.equal(events.filter(event => event.event === "block_created" && event.block === f.ids[name]).length, 1);

      const unused = createServer();
      unused.listen(0, "127.0.0.1");
      await once(unused, "listening");
      const offlinePort = unused.address().port;
      await new Promise(resolve => unused.close(resolve));
      json(join(f.env.REX_EFFORT_HOME, "burst.json"), { hosts: { offline: "http://127.0.0.1:" + offlinePort } });
      const bridge = f.start([worker], true);
      const [port] = await once(bridge.child, "message", { signal: AbortSignal.timeout(10_000) });
      const outage = await post("http://127.0.0.1:" + port, "burst", effort + "@offline", request("Offline"));
      assert.notEqual(outage.status, 200);
      assert.equal((await lookup(restarted, "Cold")).result.phase, "started");
      const remaining = f.blocks();
      delete remaining[f.ids.Warm];
      json(join(f.dir, "blocks.json"), remaining);
      const missing = await lookup(restarted, "Warm");
      assert.equal(missing.result.phase, "uncertain");
      assert.equal(missing.evidence.rexBlock, "absent");
      return { clientExit: "started", engineRestart: "uncertain", rexDisconnect: "uncertain", remoteOutage: outage.status,
        checkoutFailure: "failed", harnessFailure: "failed", duplicateBlocks: 0 };
    } finally {
      for (const client of clients) client.stop();
    }
  });
}

async function fileRecoveryTests(previousRoot) {
  assert.ok(previousRoot, "Supply the previous checkout with --file-recovery-from=/path/to/checkout");
  const previousCheckout = resolve(previousRoot);
  const previous = join(previousCheckout, "bin/rex-effort");
  assert.ok(existsSync(previous) && realpathSync(previous) !== realpathSync(entry), "Use a separate previous Effort checkout");
  const previousTransport = ["engine/node/src/node/engineClient.ts", "mac-app/src/main/serve.ts"].map(path => join(previousCheckout, path)).find(existsSync);
  assert.ok(previousTransport, "The previous checkout includes its client transport");
  const { serveLink: previousClient } = await import(pathToFileURL(previousTransport).href);
  return withFixture(async f => {
    const statePath = join(f.env.REX_EFFORT_STATE, "state.json");
    const socket = join(f.env.REX_EFFORT_STATE, "serve.sock");
    const receipts = join(f.env.REX_EFFORT_STATE, "burst-receipts");
    const audit = join(f.env.REX_EFFORT_STATE, "actions.jsonl");
    const rotatedAudit = join(f.env.REX_EFFORT_STATE, "actions.1.jsonl");
    const config = join(f.env.REX_EFFORT_HOME, "efforts", effort + ".json");
    const transcript = join(f.dir, "legacy-transcript.jsonl");
    const legacyBlock = "block:older-predecessor";
    const at = "2025-09-13T12:00:00.000Z";
    writeFileSync(transcript, '{"text":"Saved transcript before the upgrade"}\n');
    writeFileSync(rotatedAudit, JSON.stringify({ action: "done", at, by: legacyBlock, text: "Older work completed" }) + "\n");
    const state = f.state();
    state.predecessors = { [f.ids.Predecessor]: legacyBlock };
    state.archived = { [legacyBlock]: { name: "Predecessor", at, cwd: join(f.trees, "predecessor") } };
    state.work_rounds = { [legacyBlock]: { number: 2 } };
    state.verdicts = { [f.ids.Predecessor]: { verdict: "accepted", round: 1, text: "First round", by: f.ids.Lead, at, done: null, stale_at: at } };
    state.transcripts = { [f.ids.Predecessor]: { kind: "opencode", session_id: "legacy-thread", transcript_path: transcript } };
    state.fixture_unknown = { preserved: true };
    json(statePath, state);

    const version = exe => execFileSync("git", ["-C", resolve(exe, "../.."), "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const cli = (exe, ...args) => execFileSync(process.execPath, [exe, "-e", effort, ...args], { cwd: f.repo, env: f.env, encoding: "utf8" });
    const id = name => "file-recovery-" + name;
    const launch = (link, name, where = {}) => link.requestEngine("burst.create", { effort, requestId: id(name), ...request(name, where) });
    const lookup = (link, name) => link.requestEngine("operation.lookup", { effort, requestId: id(name) });
    const history = () => [rotatedAudit, audit].flatMap(path => existsSync(path)
      ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : []);
    const activeFiles = [];
    const snapshot = () => new Map([
      statePath, audit, rotatedAudit, config, transcript, ...activeFiles,
      ...readdirSync(receipts).filter(name => name.endsWith(".json")).map(name => join(receipts, name)),
      ...Object.values(f.state().spawned).flatMap(record => record.brief ? [record.brief] : []),
    ].map(path => [path, readFileSync(path)]));
    const queue = () => f.state().queue.map(({ name, request_id, after, status }) => [name, request_id, after, status]);
    const clients = [];
    async function connect(client, description) {
      const link = client({ start: () => createConnection(socket), engine: "typescript", onEvent() {}, onState() {}, retryMs: 50 });
      clients.push(link);
      link.start();
      await eventual(link.up, description);
      return link;
    }
    async function startEngine(exe) {
      const daemon = f.start([exe, "serve", "--daemon"]);
      const link = await connect(serveLink, "fixture engine socket from " + exe);
      return { link, stop: async () => { link.stop(); await stop(daemon); } };
    }
    const creations = block => readFileSync(join(f.dir, "events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse)
      .filter(event => event.event === "block_created" && (!block || event.block === block));

    try {
      const original = await startEngine(previous);
      const cold = await launch(original.link, "Cold");
      assert.equal(cold.phase, "started");
      assert.equal(cold.block, f.ids.Cold);
      for (const name of ["BeforeA", "BeforeB"]) {
        assert.equal((await launch(original.link, name, { after: f.ids.Predecessor })).phase, "queued");
      }
      await original.stop();
      // The v1 receipt shape before operation journal metadata was added.
      const coldPath = join(receipts, id("Cold") + ".json");
      const { version: receiptVersion, effort: receiptEffort, requestId, fingerprint, outcome } = readJson(coldPath);
      json(coldPath, { version: receiptVersion, effort: receiptEffort, requestId, fingerprint, outcome });
      const beforeQueue = queue();
      const beforeHistory = history();
      const beforeInterrupt = snapshot();

      // Suspend a real CLI writer after writing its private replacement and before the atomic rename.
      const marker = join(f.dir, "before-rename");
      const preload = join(f.dir, "pause-rename.mjs");
      writeFileSync(preload, `
        import fs from "node:fs";
        import { syncBuiltinESMExports } from "node:module";
        const rename = fs.renameSync;
        fs.renameSync = (from, to) => {
          if (to === ${JSON.stringify(statePath)}) {
            fs.writeFileSync(${JSON.stringify(marker)}, from);
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
          }
          return rename(from, to);
        };
        syncBuiltinESMExports();
      `);
      const move = ["queue", "move", "BeforeB", "1"];
      const interrupted = f.start(["--import", preload, entry, "-e", effort, ...move]);
      const abandoned = await eventual(() => existsSync(marker) && readFileSync(marker, "utf8"), "new CLI reaches state rename");
      assert.deepEqual(readJson(abandoned).queue.map(item => item.name), ["BeforeB", "BeforeA"]);
      interrupted.child.kill("SIGKILL");
      assert.deepEqual(await interrupted.done, [null, "SIGKILL"]);
      assert.deepEqual(snapshot(), beforeInterrupt, "the interrupted upgrade changed no durable bytes");

      const upgraded = await startEngine(entry);
      assert.deepEqual((await lookup(upgraded.link, "Cold")).result, cold);
      assert.deepEqual(queue(), beforeQueue);
      assert.deepEqual(history(), beforeHistory);
      cli(entry, ...move);
      assert.deepEqual(queue(), [...beforeQueue].reverse());
      const warm = await launch(upgraded.link, "Warm");
      assert.equal(warm.phase, "started");
      assert.equal(warm.block, f.ids.Warm);
      const next = await launch(upgraded.link, "AfterUpgrade", { after: f.ids.Warm });
      assert.equal(next.phase, "queued");
      const lost = await launch(upgraded.link, "Lost");
      assert.equal(lost.phase, "uncertain");
      const lostReceipt = await lookup(upgraded.link, "Lost");
      const lostCheckout = join(f.trees, "repo-lost");
      assert.equal(lostReceipt.result.phase, "uncertain");
      assert.equal(lostReceipt.resources.checkout, lostCheckout);
      assert.equal(f.blocks()[f.ids.Lost].process.foreground.cwd, lostCheckout);
      assert.equal(creations(f.ids.Lost).length, 1);
      for (const [name, cwd] of [["confirmed", join(f.trees, "repo-warm")], ["uncertain", lostCheckout]]) {
        const path = join(cwd, "unsaved-work.txt");
        writeFileSync(path, "Uncommitted work in the " + name + " fixture block.\n");
        activeFiles.push(path);
      }
      const earlierClient = await connect(previousClient, "earlier client connected to the candidate engine");
      assert.deepEqual((await lookup(earlierClient, "Warm")).result, warm);
      assert.deepEqual((await lookup(earlierClient, "Lost")).resources, lostReceipt.resources);
      earlierClient.stop();
      await upgraded.stop();

      const beforeRollback = snapshot();
      const rollbackQueue = queue();
      const rollbackHistory = history();
      assert.deepEqual(rollbackHistory.slice(0, beforeHistory.length), beforeHistory);
      const restored = await startEngine(previous);
      const restoredUncertain = await lookup(restored.link, "Lost");
      assert.deepEqual(restoredUncertain.result, lostReceipt.result);
      assert.deepEqual(restoredUncertain.resources, lostReceipt.resources);
      assert.equal(creations(f.ids.Lost).length, 1, "rollback does not automatically replay an uncertain launch");
      assert.deepEqual((await lookup(restored.link, "Cold")).result, cold);
      assert.deepEqual((await lookup(restored.link, "Warm")).result, warm);
      assert.deepEqual((await lookup(restored.link, "AfterUpgrade")).result, next);
      assert.deepEqual(await launch(restored.link, "Warm"), warm, "the restored installation must not launch another block");
      const restoredRows = JSON.parse(cli(previous, "queue", "--json"));
      assert.deepEqual(restoredRows.map(row => [row.name, row.after, row.status]), rollbackQueue.map(([name, , after, status]) => [name, after, status]));
      assert.deepEqual(queue(), rollbackQueue);
      assert.deepEqual(history(), rollbackHistory);
      assert.deepEqual(snapshot(), beforeRollback, "rollback kept the latest state and history bytes in place");
      assert.deepEqual(await launch(restored.link, "Lost"), lostReceipt.result);
      assert.equal(creations(f.ids.Lost).length, 1, "the same uncertain request does not create another block after rollback");
      const afterRetry = snapshot();
      const lostPath = join(receipts, id("Lost") + ".json");
      const { updatedAt: beforeRetryAt, ...previousRecord } = JSON.parse(beforeRollback.get(lostPath));
      const { updatedAt: afterRetryAt, ...retriedRecord } = JSON.parse(afterRetry.get(lostPath));
      assert.ok(Date.parse(afterRetryAt) >= Date.parse(beforeRetryAt));
      assert.deepEqual(retriedRecord, previousRecord);
      for (const [path, bytes] of beforeRollback) {
        if (path !== lostPath) assert.deepEqual(afterRetry.get(path), bytes);
      }
      assert.deepEqual(f.state().work_rounds, state.work_rounds);
      assert.deepEqual(f.state().verdicts, state.verdicts);
      assert.deepEqual(f.state().archived, state.archived);
      assert.deepEqual(f.state().predecessors, state.predecessors);
      assert.deepEqual(f.state().transcripts, state.transcripts);
      assert.deepEqual(f.state().fixture_unknown, state.fixture_unknown);
      assert.deepEqual(Object.keys(f.blocks()).sort(), [f.ids.Lead, f.ids.Predecessor, f.ids.Cold, f.ids.Warm, f.ids.Lost].sort());
      assert.equal(f.blocks()[f.ids.Lost].process.foreground.cwd, lostCheckout);
      const saved = f.state().spawned;
      for (const name of ["Cold", "Warm"]) {
        const worktree = join(f.trees, "repo-" + name.toLowerCase());
        assert.equal(saved[f.ids[name]].dir, worktree);
        assert.equal(f.blocks()[f.ids[name]].process.foreground.cwd, worktree);
        assert.equal(git(f.env, worktree, "rev-parse", "HEAD"), saved[f.ids[name]].base_commit);
      }
      cli(previous, "queue", "move", "AfterUpgrade", "1");
      assert.deepEqual(queue(), [rollbackQueue.at(-1), ...rollbackQueue.slice(0, -1)]);
      assert.deepEqual(f.state().spawned, saved);
      const afterPreviousWrite = history();
      assert.deepEqual(afterPreviousWrite.slice(0, -1), rollbackHistory);
      assert.equal(afterPreviousWrite.at(-1).action, "queue_move");
      const afterWriteFiles = snapshot();
      for (const [path, bytes] of afterRetry) {
        if (path !== statePath && path !== audit) assert.deepEqual(afterWriteFiles.get(path), bytes);
      }
      assert.equal(creations().length, 3);
      return {
        previous: version(previous), resumed: version(entry), interruptedBeforeRename: true, duplicateBlocks: 0,
        rollbackMatchesLatestBytes: true, preservedFiles: beforeRollback.size, queueEntries: rollbackQueue.length,
        actionRecords: rollbackHistory.length, actionRecordsAfterPreviousWrite: afterPreviousWrite.length,
        receiptFiles: readdirSync(receipts).filter(name => name.endsWith(".json")).length,
        crossVersionReceiptReads: 2, uncertainAfterRollback: restoredUncertain.result.phase,
        uncertainCreationAttempts: creations(f.ids.Lost).length, uncommittedFilesPreserved: activeFiles.length,
      };
    } finally {
      for (const client of clients) client.stop();
    }
  });
}

if (installedArtifacts) {
  const current = await readInstalledArtifacts(installedArtifacts, root);
  assert.equal(current.mode, "isolated", "The candidate uses separately installed artifacts");
  const previous = installedBaseline ? await readInstalledArtifacts(installedBaseline, root) : null;
  if (previous) assert.equal(previous.mode, "milestone-8");
  const kit = { withFixture, effort, task, eventual, request, burstArgs, post, observeSubmit,
    traceCommand, tracedCli, tracedExecutables, stop, waitForFixtureBoard, burstRequestKey };
  const baseline = previous && !installedSkewOnly ? await installedClientProof(previous, kit, { samples, trace, recovery: false }) : null;
  const candidate = installedSkewOnly ? null : await installedClientProof(current, kit, { samples, trace, recovery: installedRecovery });
  let skew = null;
  if (installedSkew) {
    const cross = (clients, engine) => ({ ...clients, artifacts: { ...clients.artifacts, engine: engine.artifacts.engine } });
    const once = { samples: 1, trace, recovery: false };
    skew = {
      currentClientsPreviousOwner: await installedClientProof(cross(current, previous), kit, { ...once, legacyEngine: true }),
      previousClientsCurrentOwner: await installedClientProof(cross(previous, current), kit, once),
      unsupportedVersion: await installedVersionRefusal(current, kit),
    };
  }
  console.log(JSON.stringify({
    host: { os: platform(), kernel: release(), arch: arch(), node: process.version, cpu: cpus()[0]?.model },
    scope: { harness: "scripted Rex", desktop: "packaged Linux runtime", verifiesDesktopAssembly: false, verifiesSigning: false },
    candidate, baseline, skew,
  }, null, 2));
} else if (livePackageUpgrade) {
  console.log(JSON.stringify(await livePackageUpgradeTests(), null, 2));
} else if (fileRecoveryFrom !== undefined) {
  console.log(JSON.stringify(await fileRecoveryTests(fileRecoveryFrom), null, 2));
} else if (mixedVersion) {
  console.log(JSON.stringify(await mixedVersionTests(), null, 2));
} else if (recovery) {
  console.log(JSON.stringify(await recoveryTests(), null, 2));
} else if (desktop !== undefined) {
  console.log(JSON.stringify(await desktopTests(realpathSync(desktop)), null, 2));
} else if (clientRecovery || confirmation) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
  try { console.log(JSON.stringify(await browserTests(browser), null, 2)); }
  finally { await browser.close(); }
} else {
  const cli = await cliTests();
  const browser = cliOnly ? null : await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
  const timings = [];
  try {
    if (browser) for (let i = 0; i < samples; i++) timings.push(await browserTests(browser));
    console.log(JSON.stringify({
      host: { os: platform(), kernel: release(), arch: arch(), cpu: cpus()[0]?.model, logicalCpus: cpus().length },
      build: { commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
        node: process.version, git: execFileSync("git", ["--version"], { encoding: "utf8" }).trim(), chromium: browser?.version() },
      cli, ...(trace ? { bridgeProcesses: timings } : { timings }),
    }, null, 2));
  } finally {
    await browser?.close();
  }
}
