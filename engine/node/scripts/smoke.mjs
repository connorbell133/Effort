import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { address } from "../src/engine/supervisor.ts";
import { verifyOfflineInstall } from "./verify-offline.mjs";

const externalPeer = process.argv.find(arg => arg.startsWith("--external-peer="))?.slice("--external-peer=".length);
const engineOnlyArtifact = process.argv.find(arg => arg.startsWith("--engine-only-artifact="))?.slice("--engine-only-artifact=".length);
const temp = realpathSync(mkdtempSync(join(tmpdir(), "effort-engine-smoke-")));
const supervisors = [];
let host, client;

const json = (path, value) => writeFileSync(path, JSON.stringify(value));
async function until(check, detail) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (check()) return;
    await sleep(40);
  }
  throw Error("Timed out waiting for " + detail);
}

try {
  const artifact = engineOnlyArtifact === undefined ? join(temp, "engine") : realpathSync(engineOnlyArtifact);
  const state = join(temp, "state");
  const home = join(temp, "config");
  const repo = join(temp, "repo");
  const trees = join(temp, "trees");
  const bin = join(temp, "fixture-bin");
  if (engineOnlyArtifact === undefined)
    cpSync(fileURLToPath(new URL("../dist/", import.meta.url)), artifact, { recursive: true, verbatimSymlinks: true });
  const manifest = JSON.parse(readFileSync(join(artifact, "engine-artifact.json"), "utf8"));
  assert.equal(manifest.executable, "bin/rex-effort-engine");
  assert.equal(manifest.compatibilityExecutable, undefined, "the extracted artifact must be engine-only");
  for (const resource of manifest.resources) assert.ok(existsSync(join(artifact, resource)), resource);
  if (engineOnlyArtifact === undefined) {
    // The commit it reports is the one it was just built from. An unpacked source tree has none.
    const repository = fileURLToPath(new URL("../../../", import.meta.url));
    const head = spawnSync("git", ["-C", repository, "rev-parse", "--show-toplevel", "HEAD"], { encoding: "utf8" });
    const [top, commit] = (head.stdout ?? "").trim().split("\n");
    if (head.status === 0 && realpathSync(top) === realpathSync(repository))
      assert.equal(manifest.sourceRevision?.replace(/-dirty$/, ""), commit, "the built engine names this checkout's commit");
  }
  const entry = join(artifact, manifest.executable);
  const env = { HOME: temp, PATH: bin + ":/usr/bin:/bin", REX_EFFORT_HOME: home, REX_EFFORT_STATE: state,
    EFFORT_BURST_FIXTURE: temp, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const run = (args, options = {}) => execFileSync(process.execPath, args, { cwd: temp, env, encoding: "utf8", ...options });
  assert.ok(!existsSync(join(artifact, "bin", "rex-effort")), "the engine package omits the public CLI");
  assert.ok(!existsSync(join(artifact, "shell")), "the engine package omits the client shell");

  assert.ok(JSON.parse(run([entry, "profiles", "--json"])).length > 0, "the owner finds defaults");
  const trace = join(temp, "trace.jsonl");
  run([entry, "settings", "--global", "--json"], { env: { ...env, REX_EFFORT_TRACE_FILE: trace } });
  const traceRows = readFileSync(trace, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.ok(traceRows.some(row => row.name === "effort.cli.settings"), "packaged production dependencies export a trace");

  for (const dir of [bin, repo, trees, state, join(home, "efforts")]) mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8" });
  git("init", "-qb", "main");
  writeFileSync(join(repo, "README.md"), "Standalone engine fixture\n");
  git("add", "README.md");
  git("-c", "user.name=Effort fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture");
  const ids = Object.fromEntries(["Lead", "Launch", "Failed"].map(name => [name, "block:" + randomUUID()]));
  const stateFile = join(state, "state.json");
  json(join(home, "efforts", "Baseline.json"), {
    session: "Baseline", state: stateFile, orchestrator: "Lead", auto_detach: false, nudge_max: 0,
    burst: { default: "fixture", worktrees: trees, agents: { fixture: { cmd: "fixture-harness", kind: "opencode" } },
      profiles: { fixture: { agent: "fixture", place: "worktree", until: "report" } } },
  });
  json(join(temp, "rex.json"), { sid: "session:" + randomUUID(), ids });
  json(join(temp, "blocks.json"), { [ids.Lead]: {
    block: { block_id: ids.Lead, label: "Lead", creator_name: "com.superlogical.terminal" },
    status: { records: [{ app: "opencode", state: "working" }] },
    process: { foreground: { cwd: repo, name: "fixture-harness" } },
  } });
  writeFileSync(join(temp, "events.jsonl"), "");
  const rex = readFileSync(new URL("./fixtures/smoke-rex.cjs", import.meta.url), "utf8");
  writeFileSync(join(bin, "rex"), "#!" + process.execPath + "\n" + rex, { mode: 0o700 });
  await verifyOfflineInstall({ entry, temp, home, state, env });
  assert.equal(run([entry, "open", "--effort", "Baseline"]), "Board window window:board\n");
  const boardCommand = JSON.parse(readFileSync(join(temp, "board-command.json"), "utf8"));
  assert.deepEqual(boardCommand.slice(-4), [entry, "tui", "--effort", join(home, "efforts", "Baseline.json")]);
  const queueConfig = join(home, "efforts", "DetachedQueue.json");
  const queueState = join(state, "detached-queue.json");
  json(queueConfig, { session: "DetachedQueue", state: queueState });
  const predecessor = "block:queue-predecessor";
  json(queueState, {
    spawned: { [predecessor]: { name: "Previous", dir: join(temp, "removed-checkout") } },
    verdicts: { [predecessor]: { verdict: "accepted", round: 0 } },
    queue: [{ name: "Next", after: predecessor, after_name: "Previous", status: "queued", args: {}, at: new Date().toISOString() }],
  });
  const modules = join(artifact, "src/engine");
  const detached = run(["--input-type=module", "-e", `
    const { loadConfig } = await import(process.argv[1]);
    const { autoQueue } = await import(process.argv[2]);
    console.log(JSON.stringify(autoQueue(loadConfig(process.argv[3]))));
  `, pathToFileURL(join(modules, "core.ts")).href, pathToFileURL(join(modules, "queue.ts")).href, queueConfig]);
  assert.deepEqual(JSON.parse(detached), ["Next"]);
  const queued = () => JSON.parse(readFileSync(queueState, "utf8")).queue[0];
  await until(() => queued().status === "failed", "the detached queue worker to record the missing checkout");
  assert.match(queued().error, /checkout of Previous .* is gone/);
  for (const name of ["Launch", "Failed"]) {
    const peer = createServer(socket => socket.once("data", data => {
      assert.equal(JSON.parse(data), "status");
      socket.end(JSON.stringify({ running: name === "Launch" }) + "\n");
    }));
    peer.listen(address(ids[name], true));
    await once(peer, "listening");
    supervisors.push(peer);
  }
  host = spawn(process.execPath, [entry, "serve", "--daemon"], { cwd: temp, env, stdio: ["ignore", "ignore", "inherit"] });
  const socket = join(state, "serve.sock");
  await until(() => existsSync(socket), "the standalone daemon socket");
  client = createConnection(socket);
  const messages = createInterface({ input: client })[Symbol.asyncIterator]();
  client.setTimeout(15_000, () => client.destroy(Error("The standalone engine did not answer")));
  async function nextMessage() {
    const next = await messages.next();
    if (next.done) throw Error("The standalone engine connection ended");
    return JSON.parse(next.value);
  }
  for (;;) {
    const state = await nextMessage();
    if (state.link === "up") {
      assert.equal(state.engine, "typescript");
      break;
    }
  }
  let requestId = 0;
  async function request(op, params) {
    const id = ++requestId;
    const message = params ? { id, version: 1, op, params } : { id, op };
    client.write(JSON.stringify(message) + "\n");
    for (;;) {
      const response = await nextMessage();
      if (response.id !== id) continue;
      if (response.error) throw Error(response.error);
      return response.result;
    }
  }
  const info = await request("ping");
  assert.equal(info.pid, host.pid);
  assert.equal(info.protocol.version, 1);
  assert.ok(info.protocol.operations.includes("operation.lookup"));
  assert.ok((await request("settings.global", {})).length > 0);
  assert.equal((await request("board", { effort: "Baseline" })).name, "Baseline");

  const submit = name => request("burst.create", {
    effort: "Baseline", requestId: randomUUID(), task: "Standalone fixture", profile: "fixture", repo, name,
  });
  let launched;
  if (externalPeer) {
    const { stdout } = await promisify(execFile)(process.execPath, [resolve(externalPeer), temp, socket, repo, ids.Lead, ids.Launch], { timeout: 65_000 });
    const proof = JSON.parse(stdout);
    launched = (await request("operation.lookup", { effort: "Baseline", requestId: proof.requestId })).result;
    const events = readFileSync(join(temp, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(events.filter(event => event.event === "block_created" && event.block === ids.Launch).length, 1);
    console.log(stdout.trim());
  } else {
    launched = await submit("Launch");
  }
  assert.equal(launched.phase, "started", JSON.stringify(launched));
  assert.equal(launched.block, ids.Launch);
  assert.equal(git("worktree", "list", "--porcelain").includes(join(trees, "repo-launch")), true);
  const failed = await submit("Failed");
  assert.equal(failed.phase, "failed", JSON.stringify(failed));
  assert.match(failed.message, /exited right after starting/);
  assert.equal(existsSync(join(trees, "repo-failed")), false);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(temp, "blocks.json"), "utf8")), ids.Failed), false);
  run([entry, "transcript"], {
    input: JSON.stringify({ session_id: "fixture-thread", transcript_path: join(temp, "fixture.jsonl") }),
    env: { ...env, REX_BLOCK: ids.Launch, REX_EFFORT_HOOK_TARGET: JSON.stringify({ block: ids.Launch, effort: "Baseline" }) },
  });
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).transcripts[ids.Launch].session_id, "fixture-thread");

  client.destroy();
  const exited = once(host, "exit", { signal: AbortSignal.timeout(10_000) });
  host.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null]);
  assert.equal(existsSync(socket), false);
  console.log("Standalone engine negotiated, ran an independent queue worker and private hook, launched with real Git and scripted Rex, and cleaned up");
} finally {
  client?.destroy();
  if (host && host.exitCode === null && host.signalCode === null) {
    const exited = once(host, "exit", { signal: AbortSignal.timeout(10_000) }).catch(() => host.kill("SIGKILL"));
    host.kill("SIGTERM");
    await exited;
  }
  for (const peer of supervisors) await new Promise(resolve => peer.close(resolve));
  rmSync(temp, { recursive: true, force: true });
}
