import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { frame, unframe } from "../../../../engine/node/src/adapters/harness/appserver.ts";
import { serveLink } from "../../../../engine/node/src/node/engineClient.ts";
import { burstFingerprint } from "../../../../engine/node/src/engine/burstReceipts.ts";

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
  const blockCheckout = join(dir, "block-checkout");
  const daemonPid = join(dir, "daemon-pid");
  const harnessBoundary = join(dir, "harness-boundary");
  mkdirSync(config);
  mkdirSync(repo);
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/bin:/bin", CODEX_HOME: dir };
  const git = execFileSync("sh", ["-c", "command -v git"], { env, encoding: "utf8" }).trim();
  const setup = (...args: string[]) => execFileSync(git, ["-C", repo, ...args], { env, stdio: "pipe" });
  setup("init", "-qb", "main");
  setup("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture");
  writeFileSync(join(config, "Fixture.json"), JSON.stringify({
    session: "Fixture", state,
    burst: { worktrees: join(dir, "trees"), default: "fixture", agents: { fixture: { cmd: "fixture", kind: "codex", thread: {}, resume: "fixture resume {thread}" } },
      profiles: { fixture: { agent: "fixture" } } },
  }));
  const harnessSocket = join(dir, "app-server-control");
  mkdirSync(harnessSocket, { mode: 0o700 });
  const threads: string[] = [], harnessCalls: string[] = [];
  const harness = createServer(peer => {
    let handshake = true, buffer = Buffer.alloc(0);
    peer.on("error", () => peer.destroy());
    peer.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (handshake) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        buffer = buffer.subarray(end + 4);
        handshake = false;
        peer.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
      }
      const { frames, rest } = unframe(buffer);
      buffer = Buffer.from(rest);
      for (const [opcode, payload] of frames) {
        if (opcode !== 1) continue;
        const { method, id } = JSON.parse(payload.toString());
        harnessCalls.push(method);
        if (id === undefined) continue;
        const threadId = "fixture-thread-" + (threads.length + 1);
        if (method === "thread/start") threads.push(threadId);
        const result = method === "thread/start" ? { thread: { id: threadId } } : {};
        peer.write(frame(Buffer.from(JSON.stringify({ id, result }))));
      }
    });
  });
  harness.listen(join(harnessSocket, "app-server-control.sock"));
  await once(harness, "listening");
  t.after(() => new Promise<void>(resolve => harness.close(() => resolve())));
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
      if (args[2] === "InterruptedHarness") {
        fs.writeFileSync(${JSON.stringify(harnessBoundary)}, "");
        process.kill(Number(fs.readFileSync(${JSON.stringify(daemonPid)}, "utf8")), "SIGKILL");
        process.exit(0);
      }
      if (args[2] === "UnknownClose") {
        console.log(JSON.stringify({ block_ids: ["block:unknown-close"] }));
        process.exit(0);
      }
      fs.appendFileSync(${JSON.stringify(creates)}, "created\\n");
      fs.writeFileSync(${JSON.stringify(blockCheckout)}, args[args.indexOf("-c") + 1]);
      console.error("Rex reply lost");
      process.exit(1);
    }
    if (args[0] === "block" && args[1] === "close") {
      console.error("Rex close reply lost");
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

  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const socket = join(dir, "serve.sock");
  async function connect() {
    const daemon = spawn(process.execPath, [cli, "serve", "--daemon"], { env, cwd: dir, stdio: "ignore" });
    const done = once(daemon, "exit");
    writeFileSync(daemonPid, String(daemon.pid));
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
    return { link, stop, done };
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
  // With both slots held, a third burst waits its turn instead of being refused, and starts once the second fails.
  const queued = first.link.requestEngine("burst.create", { ...params, requestId: "fixture-queued", profile: "does-not-exist" });
  assert.deepEqual(await replayed, previous);
  await wrong;
  assert.equal((await second).phase, "failed");
  const waited = await queued;
  assert.equal(waited.phase, "failed");
  assert.doesNotMatch(waited.message, /busy/, "the queued burst ran and failed on its own settings");
  writeFileSync(gitRelease, "");
  const one = await pending;
  assert.equal(one.phase, "uncertain");
  assert.deepEqual(await duplicate, one);
  assert.equal(readFileSync(creates, "utf8"), "created\n");
  const checkout = readFileSync(blockCheckout, "utf8");
  assert.ok(existsSync(join(checkout, ".git")), "the block with the lost reply can still use its checkout");
  await first.stop();

  const restarted = await connect();
  const recovered = await restarted.link.requestEngine("operation.lookup", { effort: "Fixture", requestId: params.requestId });
  assert.equal(recovered?.result.phase, "uncertain");
  assert.equal(recovered?.resources?.session, "session:fixture");
  assert.equal(recovered?.resources?.checkout, checkout);
  assert.equal(recovered?.resources?.thread, threads[0]);
  assert.equal((await restarted.link.requestEngine("burst.create", params)).phase, "uncertain");
  assert.equal(readFileSync(creates, "utf8"), "created\n");
  assert.equal(threads.length, 1);
  assert.equal(harnessCalls.includes("thread/read"), false, "a lost acknowledgement does not interrupt the prepared thread");

  const interrupted = { ...params, name: "InterruptedHarness", requestId: "fixture-harness" };
  const submitted = restarted.link.requestEngine("burst.create", interrupted).catch(() => null);
  await waitFor(() => existsSync(harnessBoundary));
  assert.deepEqual(await restarted.done, [null, "SIGKILL"]);
  assert.equal(await submitted, null);
  await restarted.stop();
  assert.equal(threads.length, 2);
  assert.equal(harnessCalls.includes("turn/start"), false);

  const resumed = await connect();
  const atHarness = await resumed.link.requestEngine("operation.lookup", { effort: "Fixture", requestId: interrupted.requestId });
  assert.equal(atHarness?.result.phase, "uncertain");
  assert.equal(atHarness?.resources?.thread, threads[1]);
  assert.ok(existsSync(atHarness?.resources?.checkout ?? ""));
  assert.equal(atHarness?.resources?.block, undefined);
  assert.deepEqual(await resumed.link.requestEngine("burst.create", interrupted), atHarness?.result);
  assert.equal(threads.length, 2);

  const close = { ...params, name: "UnknownClose", requestId: "fixture-close" };
  const unknown = await resumed.link.requestEngine("burst.create", close);
  assert.equal(unknown.phase, "uncertain");
  assert.equal("block" in unknown && unknown.block, "block:unknown-close");
  const closing = await resumed.link.requestEngine("operation.lookup", { effort: "Fixture", requestId: close.requestId });
  assert.equal(closing?.resources?.thread, threads[2]);
  assert.ok(existsSync(closing?.resources?.checkout ?? ""));
  assert.equal(harnessCalls.includes("thread/read"), false, "a lost close reply also retains the thread");
});

test("a crash on either side of Git worktree creation preserves the exact candidate without retrying", (t) => {
  const dir = mkdtempSync("/tmp/effort-checkout-receipt-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/bin:/bin", CODEX_HOME: dir };
  const repo = join(dir, "repo"), config = join(dir, "efforts"), trees = join(dir, "trees");
  const alias = join(dir, "trees-alias");
  const realGit = execFileSync("sh", ["-c", "command -v git"], { env, encoding: "utf8" }).trim();
  for (const path of [repo, config, trees]) mkdirSync(path);
  symlinkSync(trees, alias, "dir");
  const git = (...args: string[]) => execFileSync(realGit, ["-C", repo, ...args], { env, stdio: "pipe" });
  git("init", "-qb", "main");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture");
  const unrelated = join(trees, "unrelated");
  git("worktree", "add", "-qb", "unrelated", unrelated);
  writeFileSync(join(unrelated, "keep"), "other work");
  writeFileSync(join(config, "Fixture.json"), JSON.stringify({
    session: "Fixture", state: join(dir, "state.json"),
    burst: { worktrees: alias, default: "fixture", agents: { fixture: { cmd: "fixture", kind: "opencode" } }, profiles: { fixture: { agent: "fixture" } } },
  }));
  const gitCalls = join(dir, "git-calls");
  writeFileSync(join(dir, "git"), `#!${process.execPath}
    const args = process.argv.slice(2), fs = require("node:fs");
    const worktree = args.includes("worktree") && args.includes("add");
    const crash = process.env.REX_FIXTURE_CRASH;
    if (worktree) fs.appendFileSync(${JSON.stringify(gitCalls)}, "create\\n");
    if (worktree && crash === "before") { process.kill(process.ppid, "SIGKILL"); process.exit(0); }
    const child = require("node:child_process").spawnSync(${JSON.stringify(realGit)}, args, { stdio: "inherit" });
    if (worktree && crash === "after" && child.status === 0) process.kill(process.ppid, "SIGKILL");
    process.exit(child.status ?? 1);
  `, { mode: 0o700 });
  const rexCalls = join(dir, "rex-calls");
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    const args = process.argv.slice(2);
    if (args[0] === "window") {
      require("node:fs").appendFileSync(${JSON.stringify(rexCalls)}, "create\\n");
      process.exit(1);
    }
    if (args[0] === "session") console.log(JSON.stringify({ sessions: [{ label: "Fixture", session_id: "session:fixture" }] }));
    else console.log(JSON.stringify({ sid: "session:fixture", blocks: [], view: { windows: [] } }));
  `, { mode: 0o700 });
  const module = JSON.stringify(new URL("../../../../engine/node/src/engine/burstReceipts.ts", import.meta.url).href);
  const nodeArgs = (script: string) => ["--input-type=module", "-e", `import { lookupBurstOperation, submitBurst } from ${module}; ${script}`];
  for (const boundary of ["before", "after"]) {
    const params = { effort: "Fixture", requestId: "fixture-git-" + boundary, name: boundary, repo, task: "Check the fixture" };
    const checkout = join(realpathSync(trees), "repo-" + boundary);
    const input = JSON.stringify(params);
    const killed = spawnSync(process.execPath, nodeArgs(`await submitBurst(${input});`), {
      cwd: dir, env: { ...env, REX_FIXTURE_CRASH: boundary }, encoding: "utf8", timeout: 10_000,
    });
    assert.equal(killed.signal, "SIGKILL", killed.stderr);
    assert.equal(existsSync(checkout), boundary === "after");
    const observed = execFileSync(process.execPath, nodeArgs(`
      const params = ${input};
      const receipt = await lookupBurstOperation(params.effort, params.requestId);
      const replay = await submitBurst(params);
      console.log(JSON.stringify({ receipt, replay }));
    `), { cwd: dir, env, encoding: "utf8" });
    const { receipt, replay } = JSON.parse(observed);
    assert.equal(receipt.result.phase, "uncertain");
    assert.equal(receipt.resources.checkout, checkout);
    assert.equal(receipt.resources.block, undefined);
    assert.deepEqual(replay, receipt.result);
    assert.equal(existsSync(checkout), boundary === "after");
    assert.equal(readFileSync(join(unrelated, "keep"), "utf8"), "other work");
  }
  assert.equal(readFileSync(gitCalls, "utf8"), "create\ncreate\n");
  assert.equal(existsSync(rexCalls), false);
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
    import { submitBurst } from ${JSON.stringify(new URL("../../../../engine/node/src/engine/burstReceipts.ts", import.meta.url).href)};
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
    import { lookupBurstOperation } from ${JSON.stringify(new URL("../../../../engine/node/src/engine/burstReceipts.ts", import.meta.url).href)};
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

test("a queue retry uses only that attempt's resources and completion survives archive", (t) => {
  const dir = mkdtempSync("/tmp/effort-queue-receipt-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, "state.json");
  const requestId = "retried";
  mkdirSync(join(dir, "burst-receipts"));
  writeFileSync(join(dir, "burst-receipts", requestId + ".json"), JSON.stringify({
    version: 1, requestId, effort: "Fixture", fingerprint: "fingerprint", state: { path: state, effort: "Fixture" },
    outcome: { phase: "uncertain", block: "block:previous" },
    resources: { queue: requestId, block: "block:previous", checkout: "/previous", session: "session:previous" },
  }));
  const script = `
    import assert from "node:assert/strict";
    import { updateState } from ${JSON.stringify(new URL("../../../../engine/node/src/engine/core.ts", import.meta.url).href)};
    import { lookupBurstOperation } from ${JSON.stringify(new URL("../../../../engine/node/src/engine/burstReceipts.ts", import.meta.url).href)};
    import { archiveEntry } from ${JSON.stringify(new URL("../../../../engine/node/src/engine/upkeep.ts", import.meta.url).href)};
    const request = ${JSON.stringify(requestId)};
    const cfg = { state: ${JSON.stringify(state)} };
    const lookup = () => lookupBurstOperation("Fixture", request);
    updateState(cfg, st => {
      st.queue.push({ name: "Dependent", request_id: request, status: "failed", error: "Worker stopped",
        claim: { dispatching: true, resources: { checkout: "/current", session: "session:current" } } });
    });
    const uncertain = await lookup();
    assert.equal(uncertain.result.phase, "uncertain");
    assert.equal(uncertain.result.block, undefined);
    assert.deepEqual(uncertain.resources, { queue: request, checkout: "/current", session: "session:current" });
    updateState(cfg, st => { st.queue[0].claim = {}; });
    assert.equal((await lookup()).result.phase, "failed");
    updateState(cfg, st => {
      const id = "block:exact";
      st.spawned[id] = { name: "Dependent", request_id: request, label: "repo/Dependent " + id, dir: "/completed" };
      st.archived[id] = archiveEntry({ id }, st);
      delete st.spawned[id];
      st.queue = [];
    });
    const completed = await lookup();
    assert.equal(completed.result.phase, "started");
    assert.equal(completed.result.block, "block:exact");
    assert.equal(completed.result.label, "repo/Dependent block:exact");
    assert.deepEqual(completed.resources, { queue: request, checkout: "/completed", block: "block:exact" });
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: dir, env: { HOME: dir, PATH: "/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir }, stdio: "pipe",
  });
});

test("replay uses the recorded state even after the effort configuration changes", (t) => {
  const dir = mkdtempSync("/tmp/effort-replay-state-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, "efforts");
  const receipts = join(dir, "burst-receipts");
  for (const path of [config, receipts]) mkdirSync(path);
  const original = join(dir, "old-state.json");
  const params = { effort: "Fixture", requestId: "recorded-state", task: "Do the work" };
  writeFileSync(join(config, "Fixture.json"), JSON.stringify({ session: "Fixture", state: join(dir, "new-state.json") }));
  writeFileSync(original, JSON.stringify({ spawned: { "block:exact": { name: "Same", request_id: params.requestId } } }));
  writeFileSync(join(receipts, params.requestId + ".json"), JSON.stringify({
    version: 1, fingerprint: burstFingerprint(params), requestId: params.requestId, effort: params.effort,
    state: { path: original, effort: params.effort }, outcome: { phase: "pending" },
  }));
  const script = `
    import assert from "node:assert/strict";
    import { rmSync } from "node:fs";
    import { submitBurst } from ${JSON.stringify(new URL("../../../../engine/node/src/engine/burstReceipts.ts", import.meta.url).href)};
    const params = ${JSON.stringify(params)};
    const first = await submitBurst(params);
    assert.equal(first.phase, "started");
    assert.equal(first.block, "block:exact");
    rmSync(${JSON.stringify(original)});
    assert.deepEqual(await submitBurst(params), first);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: dir, env: { HOME: dir, PATH: "/usr/bin:/bin", REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir }, stdio: "pipe",
  });
});
