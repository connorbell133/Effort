import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

test("the owner accepts caller-neutral burst operations alongside the v1 CLI names", { timeout: 45_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-caller-burst-wire-"));
  const stateDir = join(dir, "host");
  const address = join(stateDir, "serve.sock");
  const stateFile = join(dir, "effort-state.json");
  const env = {
    HOME: dir, PATH: [dir, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    REX_EFFORT_HOME: dir, REX_EFFORT_STATE: stateDir,
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  };
  const block = "block:caller", session = "session:fixture";
  const effort = "Fixture";
  const repo = join(dir, "repo");
  mkdirSync(join(dir, "efforts"));
  mkdirSync(stateDir);
  execFileSync("git", ["init", "-qb", "main", repo], { env });
  execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "commit", "--allow-empty", "-qm", "fixture"], { env });
  writeFileSync(join(dir, "efforts", effort + ".json"), JSON.stringify({
    session: "Baseline", state: stateFile, auto_detach: false, nudge_max: 0,
    burst: { profiles: { fixture: { agent: "fixture-harness" } } },
  }));
  writeFileSync(join(dir, "rex.json"), JSON.stringify({ sid: session, ids: {} }));
  const blocks = join(dir, "blocks.json");
  writeFileSync(blocks, JSON.stringify({
    [block]: {
      block: { block_id: block, label: "Previous", creator_name: "com.superlogical.terminal" },
      status: { records: [{ app: "codex", state: "working" }] },
      process: { foreground: { cwd: repo, name: "fixture-harness" } },
    },
  }));
  writeFileSync(join(dir, "events.jsonl"), "");
  const rex = readFileSync(new URL("../../scripts/fixtures/smoke-rex.cjs", import.meta.url), "utf8")
    .replace("process.env.EFFORT_BURST_FIXTURE", JSON.stringify(dir));
  writeFileSync(join(dir, "rex"), "#!" + process.execPath + "\n" + rex, { mode: 0o700 });
  const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
  const owner = spawn(process.execPath, [entry, "serve", "--daemon"], { cwd: dir, env, stdio: ["ignore", "ignore", "pipe"] });
  const stopped = once(owner, "close");
  let stderr = "";
  owner.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
  let socket: ReturnType<typeof createConnection> | undefined;
  t.after(async () => {
    socket?.destroy();
    owner.kill("SIGTERM");
    try { await stopped; } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  for (let i = 0; i < 240 && !existsSync(address) && owner.exitCode === null; i++) await delay(25);
  assert.ok(existsSync(address), stderr);
  socket = createConnection(address);
  socket.setTimeout(10_000, () => socket?.destroy(Error("The fixture owner did not answer.")));
  await once(socket, "connect");
  const peers = createInterface({ input: socket })[Symbol.asyncIterator]();
  const next = async () => {
    const frame = await peers.next();
    assert.equal(frame.done, false, stderr);
    return JSON.parse(frame.value);
  };
  while ((await next()).link !== "up") { /* the owner is connecting its scripted Rex link */ }
  let id = 0;
  async function request(op: string, params?: object) {
    const current = ++id;
    const progress = [];
    socket!.write(JSON.stringify(params ? { id, version: 1, op, params } : { id, op }) + "\n");
    for (;;) {
      const frame = await next();
      if (frame.id !== current) continue;
      if (!frame.progress) return { ...frame, progress };
      progress.push(frame.progress);
    }
  }

  const capability = await request("ping");
  for (const prefix of ["burst.cli", "burst.caller"])
    for (const action of ["resolve", "check", "create"])
      assert.ok(capability.result.protocol.operations.includes(prefix + "." + action));
  const legacy = (await request("burst.cli.resolve", { effort, block, session, check: true })).result;
  const neutral = (await request("burst.caller.resolve", { effort, caller: { block, session, cwd: dir }, intent: "check" })).result;
  assert.deepEqual(legacy, { effort, block, mode: "effort" });
  assert.deepEqual(neutral, { effort, mode: "effort", caller: { block, cwd: dir } });
  const options = { profile: "fixture", dir: "repo" };
  const checked = await request("burst.caller.check", { ...neutral, options });
  assert.deepEqual(checked.result, (await request("burst.cli.check", { ...legacy, cwd: dir, options })).result);
  assert.equal(checked.result.checkout, repo);
  for (const wrong of [
    { ...neutral, mode: "session", options },
    { ...neutral, caller: { cwd: dir, block: "block:foreign" }, options },
    { ...neutral, options: { ...options, approved: true } },
  ]) assert.equal((await request("burst.caller.check", wrong)).code, "invalid_request");

  const queue = { profile: "fixture", name: "Queued", after: "Previous", level: "high" };
  const brief = { source: "file", text: "# Original bytes\r\n🐍\n" };
  const intent = { ...neutral, requestId: "fixture-receipt", task: "Run checks", options: queue, brief };
  const launched = await request("burst.caller.create", intent);
  assert.equal(launched.result?.phase, "queued", JSON.stringify(launched));
  assert.ok(launched.progress.some((frame: { kind: string; text: string }) => frame.kind === "diagnostic" &&
    frame.text.includes("has no effort flag")), "worker progress reaches the neutral caller");
  const saved = JSON.parse(readFileSync(stateFile, "utf8"));
  assert.equal(saved.queue.length, 1);
  assert.equal(saved.queue[0].by, block);
  assert.deepEqual(readFileSync(saved.queue[0].args.brief), Buffer.from(brief.text));

  writeFileSync(blocks, "{}");
  const fresh = { ...intent, requestId: "stale-caller", options: { ...queue, name: "Must not dispatch" } };
  assert.equal((await request("burst.caller.create", fresh)).code, "invalid_request");
  assert.equal((await request("operation.lookup", { effort, requestId: fresh.requestId })).result, null);
  const replay = { ...intent, options: { level: "high", after: "Previous", name: "Queued", profile: "fixture" },
    brief: { text: brief.text, source: brief.source } };
  assert.deepEqual((await request("burst.caller.create", replay)).result, launched.result);
  assert.deepEqual((await request("burst.cli.create", {
    ...legacy, cwd: dir, options: queue, requestId: intent.requestId, task: intent.task, brief,
  })).result, launched.result);
  assert.deepEqual((await request("operation.lookup", { effort, requestId: intent.requestId })).result.result, launched.result);
  assert.equal((await request("burst.caller.create", { ...intent, brief: { ...brief, text: "changed" } })).code, "invalid_request");
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).queue.length, 1);
});
