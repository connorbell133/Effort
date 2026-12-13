import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { serveLink } from "../main/serve.ts";
import { burstFingerprint } from "./burstReceipts.ts";

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (predicate()) return;
    await delay(20);
  }
  throw Error("Timed out waiting for the burst receipt fixture");
}

test("a stalled launch leaves the daemon responsive and an uncertain request is never launched again", async (t) => {
  const dir = mkdtempSync("/tmp/effort-receipt-");
  const stops: (() => Promise<void>)[] = [];
  t.after(async () => {
    await Promise.all(stops.map(stop => stop()));
    rmSync(dir, { recursive: true, force: true });
  });
  const config = join(dir, "efforts"), repo = join(dir, "repo"), state = join(dir, "state.json");
  const gitStarted = join(dir, "git-started"), gitRelease = join(dir, "git-release"), creates = join(dir, "creates");
  mkdirSync(config);
  mkdirSync(repo);
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/bin:/bin" };
  const git = execFileSync("sh", ["-c", "command -v git"], { env, encoding: "utf8" }).trim();
  const setup = (...args: string[]) => execFileSync(git, ["-C", repo, ...args], { env, stdio: "pipe" });
  setup("init", "-qb", "main");
  setup("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture");
  writeFileSync(join(config, "Fixture.json"), JSON.stringify({
    session: "Fixture", state,
    burst: { worktrees: join(dir, "trees"), default: "fixture", agents: { fixture: { cmd: "fixture", kind: "opencode" } },
      profiles: { fixture: { agent: "fixture" } } },
  }));
  writeFileSync(join(dir, "git"), `#!${process.execPath}
    const args = process.argv.slice(2), fs = require("node:fs");
    const invoke = () => process.exit(require("node:child_process").spawnSync(${JSON.stringify(git)}, args, { stdio: "inherit" }).status ?? 1);
    if (args.includes("get-url") && !fs.existsSync(${JSON.stringify(gitRelease)})) {
      fs.writeFileSync(${JSON.stringify(gitStarted)}, "");
      const timer = setInterval(() => {
        if (fs.existsSync(${JSON.stringify(gitRelease)})) { clearInterval(timer); invoke(); }
      }, 10);
    } else invoke();
  `, { mode: 0o700 });
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    const args = process.argv.slice(2), fs = require("node:fs");
    const sessions = { sessions: [{ label: "Fixture", session_id: "session:fixture" }] };
    if (args[0] === "window") {
      fs.appendFileSync(${JSON.stringify(creates)}, "created\\n");
      console.error("Rex reply lost");
      process.exit(1);
    }
    if (args.includes("--all")) {
      const {fifo} = JSON.parse(args.at(-1));
      require("node:readline").createInterface({input:fs.createReadStream(fifo)}).on("line", line => {
        const q=JSON.parse(line);
        console.log(JSON.stringify({ id:q.id, result:q.method==="session.list"?sessions:{blocks:[],view:{windows:[]}} }));
      });
    } else if (args[0] === "do") console.log(JSON.stringify({sid:"session:fixture",blocks:[],view:{windows:[]}}));
    else if (args[0] === "session") console.log(JSON.stringify(sessions));
    else console.log("{}");
  `, { mode: 0o700 });

  const cli = fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url));
  const socket = join(dir, "serve.sock");
  async function connect() {
    const daemon = spawn(process.execPath, [cli, "serve", "--daemon"], { env, cwd: dir, stdio: "ignore" });
    const done = once(daemon, "exit");
    const link = serveLink({ start: () => createConnection(socket), engine: "typescript", onEvent() {}, onState() {} });
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      link.stop();
      writeFileSync(gitRelease, "");
      daemon.kill("SIGTERM");
      await done;
    };
    stops.push(stop);
    await waitFor(() => existsSync(socket));
    link.start();
    await waitFor(link.up);
    return { link, stop };
  }

  const first = await connect();
  await first.link.requestEngine("board", { effort: "Fixture" });
  const params = { effort: "Fixture", requestId: "fixture-once", name: "Once", repo, task: "Check the fixture" };
  const pending = first.link.requestEngine("burst.create", params);
  const duplicate = first.link.requestEngine("burst.create", params);
  await waitFor(() => existsSync(gitStarted));
  const receipt = join(dir, "burst-receipts", "fixture-once.json");
  const initial = await first.link.requestEngine("operation.lookup", { effort: "Fixture", requestId: params.requestId });
  assert.equal(initial?.result.phase, "in_progress");
  assert.equal(initial?.operation, "burst.create");
  assert.ok(initial?.host);
  assert.equal(await first.link.requestEngine("operation.lookup", { effort: "Another", requestId: params.requestId }), null);
  assert.equal(JSON.parse(readFileSync(receipt, "utf8")).outcome.phase, "pending");
  assert.equal(JSON.parse(readFileSync(receipt, "utf8")).fingerprint, burstFingerprint(params));
  const reads = await Promise.race([
    Promise.all([first.link.request("ping"), first.link.requestEngine("board", { effort: "Fixture" })]),
    delay(1500, null, { ref: false }),
  ]);
  assert.ok(reads, "ping and cached board were available while Git was stalled");
  await assert.rejects(first.link.requestEngine("burst.create", { ...params, task: "different" }), { code: "invalid_request" });
  const replay = { ...params, name: "Previous", requestId: "fixture-replay" };
  const previous = {
    phase: "started", effort: replay.effort, requestId: replay.requestId, name: replay.name,
    block: "block:previous", label: "repo/Previous block:previous", harness: "settled",
  };
  writeFileSync(join(dir, "burst-receipts", "fixture-replay.json"), JSON.stringify({
    version: 1, effort: replay.effort, requestId: replay.requestId, fingerprint: burstFingerprint(replay), outcome: previous,
  }));
  // The first worker still holds a slot. Send these together while the second worker is starting.
  const second = first.link.requestEngine("burst.create", { ...params, requestId: "fixture-second", profile: "does-not-exist" });
  const replayed = first.link.requestEngine("burst.create", replay);
  const wrong = assert.rejects(first.link.requestEngine("burst.create", { ...replay, task: "new settings" }), { code: "invalid_request" });
  const refused = await first.link.requestEngine("burst.create", { ...params, requestId: "fixture-busy" });
  assert.deepEqual(await replayed, previous);
  await wrong;
  assert.deepEqual(refused, {
    phase: "failed", effort: "Fixture", requestId: "fixture-busy", message: "The engine is busy starting bursts. Try again.",
  });
  assert.equal(await first.link.requestEngine("operation.lookup", { effort: "Fixture", requestId: "fixture-busy" }), null);
  assert.equal((await second).phase, "failed");
  writeFileSync(gitRelease, "");
  const one = await pending;
  assert.equal(one.phase, "uncertain");
  assert.deepEqual(await duplicate, one);
  assert.equal(readFileSync(creates, "utf8"), "created\n");
  await first.stop();

  const restarted = await connect();
  const recovered = await restarted.link.requestEngine("operation.lookup", { effort: "Fixture", requestId: params.requestId });
  assert.equal(recovered?.result.phase, "uncertain");
  assert.equal(recovered?.resources?.session, "session:fixture");
  assert.equal((await restarted.link.requestEngine("burst.create", params)).phase, "uncertain");
  assert.equal(readFileSync(creates, "utf8"), "created\n");
});

test("a failed queued burst remains failed when its pending receipt is recovered", (t) => {
  const dir = mkdtempSync("/tmp/effort-failed-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "efforts"));
  mkdirSync(join(dir, "burst-receipts"));
  writeFileSync(join(dir, "efforts/Fixture.json"), JSON.stringify({ session: "Fixture", state: join(dir, "state.json") }));
  writeFileSync(join(dir, "state.json"), JSON.stringify({
    queue: [{ name: "Dependent", request_id: "fixture-failed", status: "failed", error: "Harness exited" }],
  }));
  const params = { effort: "Fixture", requestId: "fixture-failed", task: "Do the work" };
  writeFileSync(join(dir, "burst-receipts/fixture-failed.json"), JSON.stringify({
    version: 1, fingerprint: burstFingerprint(params), requestId: params.requestId, effort: params.effort,
    outcome: { phase: "pending" },
  }));
  const program = `
    import { submitBurst } from ${JSON.stringify(new URL("./burstReceipts.ts", import.meta.url).href)};
    console.log(JSON.stringify(await submitBurst(${JSON.stringify(params)})));
  `;
  const result = execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    cwd: dir, env: { HOME: dir, PATH: "/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir }, encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(result), { phase: "failed", effort: "Fixture", requestId: "fixture-failed", message: "Harness exited" });
});

test("receipt lookup only reconciles an exact request identity", (t) => {
  const dir = mkdtempSync("/tmp/effort-identity-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "burst-receipts"));
  mkdirSync(join(dir, "efforts"));
  const state = join(dir, "state.json");
  writeFileSync(join(dir, "efforts/Fixture.json"), JSON.stringify({ session: "Fixture", state }));
  const file = join(dir, "burst-receipts/candidate.json");
  writeFileSync(file, JSON.stringify({
    version: 1, requestId: "candidate", effort: "Fixture", fingerprint: "fingerprint",
    outcome: { phase: "pending" },
  }));
  writeFileSync(state, JSON.stringify({ spawned: { "block:old": { name: "Candidate", request_id: "another" } } }));
  const program = `
    import assert from "node:assert/strict";
    import { writeFileSync } from "node:fs";
    import { lookupBurstOperation } from ${JSON.stringify(new URL("./burstReceipts.ts", import.meta.url).href)};
    const lookup = () => lookupBurstOperation("Fixture", "candidate");
    assert.equal((await lookup()).result.phase, "uncertain");
    writeFileSync(${JSON.stringify(state)}, JSON.stringify({ spawned: {
      "block:old": { name: "Candidate", request_id: "another" },
      "block:exact": { name: "Candidate", request_id: "candidate" },
    } }));
    const result = (await lookup()).result;
    assert.equal(result.phase, "started");
    assert.equal(result.block, "block:exact");
    writeFileSync(${JSON.stringify(state)}, JSON.stringify({}));
    assert.deepEqual((await lookup()).result, result);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    cwd: dir, env: { HOME: dir, PATH: "/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir }, stdio: "pipe",
  });
});
