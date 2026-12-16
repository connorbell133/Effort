import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { serveLink } from "../../../../engine/node/src/node/engineClient.ts";
import { address } from "../../../../engine/node/src/engine/supervisor.ts";

async function waitFor(predicate: () => unknown | Promise<unknown>, description: string) {
  for (let i = 0; i < 250; i++) {
    if (await predicate()) return;
    await delay(30);
  }
  throw Error("Timed out waiting for " + description);
}

test("the host resumes only undispatched queue work and preserves competing CLI state", { timeout: 35_000 }, async (t) => {
  const dir = realpathSync(mkdtempSync("/tmp/effort-host-queue-"));
  const efforts = join(dir, "efforts");
  const state = join(dir, "state.json");
  const socket = join(dir, "serve.sock");
  const blocked = join(dir, "blocked");
  const immediateBlocked = join(dir, "immediate-blocked");
  const release = join(dir, "release");
  const externalWork = join(dir, "external-work");
  const created = join(dir, "created.jsonl");
  const pid = join(dir, "daemon-pid");
  const block = "block:" + randomUUID();
  const lost = "block:" + randomUUID();
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/bin:/bin" };
  const git = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8", env }).trim();
  const links: ReturnType<typeof serveLink>[] = [];
  let daemon: ReturnType<typeof spawn> | undefined;
  let exited: Promise<unknown[]> | undefined;
  const running = createServer(peer => peer.once("data", () => peer.end('{"running":true}\n')));
  t.after(async () => {
    for (const link of links) link.stop();
    writeFileSync(release, "");
    if (daemon) daemon.kill("SIGTERM");
    await exited;
    if (running.listening) await new Promise<void>(resolve => running.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(efforts);
  running.listen(address(block, true));
  await once(running, "listening");

  const repos = ["first", "unrelated", "immediate"].map(name => join(dir, name));
  for (const repo of repos) {
    execFileSync(git, ["init", "-qb", "work", repo], { env });
    execFileSync(git, ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture"], { env });
  }
  const predecessors = { "block:a": { name: "A", dir: repos[0] }, "block:x": { name: "X", dir: repos[1] } };
  writeFileSync(join(efforts, "Fixture.json"), JSON.stringify({
    session: "Fixture", state, interval: 1, auto_detach: false, notify_orchestrator: false, nudge_max: 0,
    burst: { checkout_policy: { protected: [] }, agents: { fixture: { cmd: "fake-harness", kind: "opencode" } },
      profiles: { fixture: { agent: "fixture", place: "dir" } }, default: "fixture" },
  }));
  writeFileSync(state, JSON.stringify({
    spawned: predecessors,
    verdicts: Object.fromEntries(Object.keys(predecessors).map(id => [id, {
      verdict: "accepted", round: 0, text: "", at: "2026-01-01T00:00:00Z", done: null, by: null,
    }])),
  }));
  writeFileSync(join(dir, "git"), `#!${process.execPath}
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    const git = () => process.exit(require("node:child_process").spawnSync(${JSON.stringify(git)}, args, { stdio: "inherit" }).status ?? 1);
    const immediate = ${JSON.stringify(repos[2])};
    const marker = process.env.REX_EFFORT_BY === "engine" ? ${JSON.stringify(blocked)}
      : args.includes(immediate) || process.cwd() === immediate ? ${JSON.stringify(immediateBlocked)} : null;
    if (marker && !fs.existsSync(${JSON.stringify(release)})) {
      fs.writeFileSync(marker, "");
      setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) git(); }, 20);
    } else git();
  `, { mode: 0o700 });
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    const session = "session:fixture";
    const sessions = { sessions: [{ session_id: session, label: "Fixture" }] };
    const created = ${JSON.stringify(created)};
    const existing = () => fs.existsSync(created) ? fs.readFileSync(created, "utf8").trim().split("\\n").filter(Boolean).map(JSON.parse) : [];
    const snap = () => ({ sid: session, view: { windows: [] }, blocks:
      [...Object.entries(${JSON.stringify(predecessors)}), ...existing()].map(([id, v]) => ({
        block: { block_id: id, creator_name: "com.superlogical.terminal", label: "q/" + v.name, placement: "detached" },
        status: { records: [{ app: "opencode", state: id === "block:x" && fs.existsSync(${JSON.stringify(externalWork)}) ? "working" : "idle" }] },
        process: { foreground: { cwd: v.dir, name: "fake-harness" } },
      })) });
    if (args.includes("--all")) {
      const { fifo } = JSON.parse(args.at(-1));
      require("node:readline").createInterface({ input: fs.createReadStream(fifo) }).on("line", line => {
        const q = JSON.parse(line);
        console.log(JSON.stringify({ id: q.id, result: q.method === "session.list" ? sessions : snap() }));
      });
    } else if (args[0] === "window" && args[1] === "new") {
      const name = args[2], id = name === "Lost" ? ${JSON.stringify(lost)} : ${JSON.stringify(block)};
      fs.appendFileSync(created, JSON.stringify([id, { name, dir: args[args.indexOf("-c") + 1] }]) + "\\n");
      if (name === "Lost") process.kill(Number(fs.readFileSync(${JSON.stringify(pid)}, "utf8")), "SIGKILL");
      else console.log(JSON.stringify({ block_ids: [id] }));
    } else if (args[0] === "do") console.log(JSON.stringify(snap()));
    else if (args[0] === "session") console.log(JSON.stringify(sessions));
    else if (args.includes("process")) console.log(JSON.stringify({ foreground: { name: "fake-harness" } }));
    else if (args.includes("format")) console.log(JSON.stringify({ content: "" }));
    else console.log("{}");
  `, { mode: 0o700 });

  const start = async () => {
    daemon = spawn(process.execPath, [cli, "serve", "--daemon"], { env, cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
    exited = once(daemon, "exit");
    let failure = "";
    daemon.stderr?.on("data", (chunk) => { failure += chunk.toString(); });
    writeFileSync(pid, String(daemon.pid));
    const connect = async () => {
      const client = serveLink({ start: () => createConnection(socket), engine: "typescript", onEvent() {}, onState() {} });
      links.push(client);
      client.start();
      await waitFor(client.up, "the daemon");
      return client;
    };
    await waitFor(() => {
      if (daemon?.exitCode != null) throw Error("Daemon exited: " + failure);
      return existsSync(socket);
    }, "the daemon socket");
    return connect;
  };
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [cli, "-e", "Fixture", ...args], { env, cwd: dir });
  const readState = () => JSON.parse(readFileSync(state, "utf8"));
  const request = { effort: "Fixture", requestId: "one-handoff", after: "A", name: "B", task: "First handoff" };
  let connect = await start();
  let browser = await connect();
  const desktop = await connect();
  await browser.requestEngine("board", { effort: "Fixture" });
  const admission = await browser.requestEngine("burst.create", request);
  // A state writer can own the lock during the host's first scheduling pass.
  assert.ok(admission.phase === "queued" || admission.phase === "starting", JSON.stringify(admission));
  await waitFor(() => existsSync(blocked), "the hosted queue worker's Git call");
  const interrupted = readState().queue[0].claim;
  const queuedAt = readState().queue[0].at;
  assert.equal(interrupted.running, true);
  assert.ok(interrupted.owner?.epoch);
  assert.equal(interrupted.dispatching, undefined);
  assert.deepEqual(await desktop.requestEngine("burst.create", request), admission);
  const operation = { effort: request.effort, requestId: request.requestId };
  assert.equal((await desktop.requestEngine("operation.lookup", operation))?.result.phase, "starting");
  const immediate = { effort: "Fixture", requestId: "second-worker", name: "Concurrent", task: "Run independently", dir: repos[2] };
  // The original submitting worker keeps its slot until it has actually exited, so this one waits its turn.
  const pending = desktop.requestEngine("burst.create", immediate).then(
    outcome => { throw Error("Immediate burst completed before its checkpoint: " + JSON.stringify(outcome)); },
  ).catch(error => String(error));
  const checkpoint = await Promise.race([
    waitFor(() => existsSync(immediateBlocked), "the separate typed launch worker's Git call").then(() => "ready"),
    pending,
  ]);
  assert.equal(checkpoint, "ready");
  // Both slots are held: a third burst waits for one instead of being refused, and has no receipt while it waits.
  const overCapacity = browser.requestEngine("burst.create", { ...immediate, requestId: "third-worker", name: "OverCapacity" })
    .then(outcome => JSON.stringify(outcome), () => "link closed");
  assert.equal(await Promise.race([overCapacity, delay(300, "waiting")]), "waiting");
  assert.equal(await browser.requestEngine("operation.lookup", { effort: "Fixture", requestId: "third-worker" }), null);
  writeFileSync(externalWork, "");
  writeFileSync(join(repos[1]!, "external-edit"), "changed");
  await Promise.all([run("note", "CLI note during prepare"), run("note", "Second concurrent note")]);
  await assert.rejects(run("queue", "start", "B"), /B is starting/);
  await waitFor(async () => {
    const board = await desktop.requestEngine("board", { effort: "Fixture" });
    return board.checkouts?.some(checkout => checkout.path === repos[1] && checkout.changes === 1)
      && board.blocks.some(block => block.id === "block:x" && block.state === "working");
  }, "the Board's independent Git and Rex reconciliation");
  assert.equal(existsSync(created), false, "the queue worker is still stalled before Rex dispatch");
  for (const link of links) link.stop();
  daemon!.kill("SIGKILL");
  await exited;
  await pending;
  // It never started: the engine stopped while it waited.
  assert.equal(await overCapacity, "link closed");
  rmSync(externalWork);
  writeFileSync(release, "");

  connect = await start();
  browser = await connect();
  await waitFor(() => readState().spawned[block], "the recovered handoff");
  assert.equal(readState().notes.length, 2);
  assert.equal(readFileSync(created, "utf8").trim().split("\n").length, 1);
  assert.equal((await browser.requestEngine("operation.lookup", operation))?.result.phase, "started");
  assert.equal(readState().spawned["block:a"].handed_to_block, block);
  const timingEvidence = () => readFileSync(join(dir, "actions.jsonl"), "utf8").trim().split("\n")
    .map(line => JSON.parse(line)).find(row => row.action === "queue_start" && row.request_id === request.requestId);
  await waitFor(() => timingEvidence(), "the durable queue timing evidence");
  assert.equal(timingEvidence().queued_at, queuedAt);
  assert.equal(timingEvidence().started_at, readState().spawned[block].at);
  assert.ok(Date.parse(timingEvidence().queued_at) <= Date.parse(timingEvidence().started_at));

  const uncertain = { ...request, requestId: "lost-handoff", after: "X", name: "Lost" };
  await browser.requestEngine("burst.create", uncertain).catch(() => {});
  await exited;
  for (const link of links) link.stop();
  connect = await start();
  browser = await connect();
  const receipt = await browser.requestEngine("operation.lookup", { effort: uncertain.effort, requestId: uncertain.requestId });
  assert.equal(receipt?.result.phase, "uncertain");
  assert.equal(receipt.resources?.checkout, repos[1]);
  assert.equal(readState().queue[0].claim.dispatching, true);
  await assert.rejects(run("queue", "start", "Lost"), /may have started in Rex/);
  assert.equal(readFileSync(created, "utf8").trim().split("\n").length, 2);
});
