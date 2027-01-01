import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Bag } from "./core.ts";

const scratch = mkdtempSync(join(tmpdir(), "effort-queue-test-"));
process.env.REX_EFFORT_HOME = join(scratch, "config");
process.env.REX_EFFORT_STATE = join(scratch, "state");
const { actions, defaults, loadConfig, loadState, record, root, serveLockPath, serveSocketPath, stateDir, successor, tryAcquireLock, updateState, workRound } = await import("./core.ts");
const { putVerdict, verdictCommand } = await import("./verdicts.ts");
const { afterId, attachQueued, autoQueue, cancelQueued, deferBurst, deferKeeps, dueQueued, finishHostQueueClaim, moveQueued, queueBurst, queueLines, queueRows, recoverHostQueue, resolveAfter, startQueued, startStandaloneQueueWhenReady } = await import("./queue.ts");
const { autoAct, detachMemo } = await import("./acting.ts");
const { address } = await import("./supervisor.ts");
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(ok(), "timed out");
};
const { assemble } = await import("./checkouts.ts");
test.after(() => rmSync(scratch, { recursive: true, force: true }));

const entry = (name: string, after: string, over: Bag = {}): Bag => ({
  name,
  after,
  after_name: after,
  args: { prompt: "do " + name },
  at: "2026-01-01T00:00:00Z",
  by: null,
  status: "queued",
  ...over,
});
const state = (): Bag => ({
  spawned: { "block:a": { name: "A", dir: "/w/repo-a", branch: "a", at: "1" } },
  archived: {},
  predecessors: {},
  verdicts: {},
  queue: [entry("B", "block:a"), entry("C", "block:a"), entry("D", "B")],
});

async function holdLegacyStateLock(cfg: Bag) {
  const program = 'open(my $f, ">>", $ARGV[0]) or die $!; flock($f, 2) or die $!; $|=1; print "ready"; alarm 4; <STDIN>;';
  const writer = spawn("/usr/bin/perl", ["-e", program, cfg.state + ".lock"]);
  const exited = once(writer, "exit");
  await once(writer.stdout, "data");
  return async () => { writer.stdin.end(); await exited; };
}

test("a queued burst is due once the block it waits for is accepted, first in line only", () => {
  const st = state();
  assert.deepEqual(dueQueued(st), []);
  st.verdicts["block:a"] = { verdict: "rejected" };
  assert.deepEqual(dueQueued(st), []);
  st.verdicts["block:a"] = { verdict: "accepted", round: 0 };
  assert.deepEqual(dueQueued(st).map((e) => e.name), ["B"]);
  // While B starts, C keeps waiting behind it.
  st.queue[0].status = "starting";
  assert.deepEqual(dueQueued(st), []);
});

test("an acceptance written before work rounds requires one fresh acceptance", () => {
  const st: Bag = { ...state(), done_seen: {}, nudged: {} };
  st.verdicts["block:a"] = { verdict: "accepted", at: "2026-01-01T00:00:00Z" };
  assert.deepEqual(dueQueued(st), []);
  assert.equal(putVerdict(st, "block:a", "accepted", "", null, null).round, 0);
  assert.deepEqual(dueQueued(st).map((e) => e.name), ["B"]);
});

test("a new host epoch recovers only claims from its own prior epoch", async () => {
  const cfg = { state: join(scratch, "epochs/state.json") };
  const scope = join(scratch, "state");
  const prior = { scope, epoch: "previous" };
  const owner = { scope, epoch: "current" };
  const start = (name: string, claim?: Bag) => entry(name, "block:a", {
    status: "starting", started_at: new Date().toISOString(),
    ...(claim ? { claim: { token: name, predecessor: "block:a", running: true, ...claim } } : {}),
  });
  const dispatched = start("Dispatched", { owner: prior, dispatching: true, resources: { block: "block:sent" } });
  const unaffected = [
    start("Legacy"), start("Manual", { round: null }), start("Detached", { round: 0 }), start("Current", { owner }),
    start("OtherHost", { owner: { scope: "/different", epoch: "previous" } }),
  ];
  updateState(cfg, st => {
    st.queue = [start("Undispatched", { owner: prior }), dispatched, ...unaffected];
  });
  const release = await holdLegacyStateLock(cfg);
  const recovered = recoverHostQueue(cfg, owner);
  try { assert.equal(loadState(cfg).queue[0].status, "starting"); }
  finally { await release(); }
  await recovered;
  const [resumed, unresolved, ...rest] = loadState(cfg).queue;
  assert.equal(resumed.status, "queued");
  assert.equal(resumed.claim, undefined);
  assert.equal(unresolved.status, "failed");
  assert.deepEqual(unresolved.claim, dispatched.claim);
  assert.deepEqual(rest, unaffected);
});

test("queue worker exit and standalone scheduling wait for legacy state without holding the host lease", async () => {
  const cfg = { state: join(scratch, "legacy-writer/state.json"), _path: join(scratch, "legacy-writer/effort.json") };
  const owner = { scope: stateDir, epoch: "active" };
  updateState(cfg, st => {
    st.verdicts["block:a"] = { verdict: "accepted", round: 0 };
    st.queue = [entry("B", "block:a", { status: "starting", claim: { token: "latest", owner } })];
  });
  let release = await holdLegacyStateLock(cfg);
  const finish = finishHostQueueClaim(cfg, "B", "latest", true);
  try { assert.equal(loadState(cfg).queue[0].status, "starting"); }
  finally { await release(); }
  await finish;
  assert.equal(loadState(cfg).queue[0].status, "queued");
  assert.deepEqual(await startStandaloneQueueWhenReady(cfg, ["block:a"]), []);

  release = await holdLegacyStateLock(cfg);
  const lease = tryAcquireLock(serveLockPath);
  try {
    assert.ok(lease, "the daemon can take the lease while standalone waits");
    const listener = createServer(peer => peer.end());
    listener.listen(serveSocketPath);
    await once(listener, "listening");
    assert.equal(loadState(cfg).queue[0].status, "queued");
    try {
      assert.deepEqual(await startStandaloneQueueWhenReady(cfg), [], "the daemon took ownership before standalone could claim");
    } finally {
      await new Promise<void>(resolve => listener.close(() => resolve()));
    }
  } finally {
    lease?.();
    await release();
  }

  release = await holdLegacyStateLock(cfg);
  const transient = tryAcquireLock(serveLockPath);
  assert.ok(transient);
  let settled = false;
  const standalone = startStandaloneQueueWhenReady(cfg).finally(() => { settled = true; });
  try {
    await delay(80);
    assert.equal(settled, false, "a transient lease holder has no daemon socket");
  } finally { transient(); }
  await release();
  assert.deepEqual(await standalone, ["B"], "a one-shot standalone command still dispatches after contention clears");
});

test("an unresolved start blocks another launch after the same predecessor even when reordered", async () => {
  const cfg: Bag = { ...defaults, name: "claims", session: "claims", _path: join(scratch, "claims.json"), state: join(scratch, "claims/state.json") };
  updateState(cfg, (st) => {
    Object.assign(st, state());
    st.predecessors["block:a2"] = "block:a";
    st.spawned["block:a2"] = st.spawned["block:a"];
    st.verdicts["block:a2"] = { verdict: "accepted", round: 0 };
    st.queue[0].claim = { token: "first", predecessor: "block:a", round: 0, running: true };
    st.queue[0].status = "starting";
    st.queue[0].started_at = new Date().toISOString();
    st.queue.push(entry("Unrelated", "block:x"));
    st.verdicts["block:x"] = { verdict: "accepted", round: 0 };
    moveQueued(st, "C", 1);
  });
  const released: string[] = [];
  assert.deepEqual(autoQueue(cfg, (_cfg, name) => released.push(name)), ["Unrelated"]);
  await assert.rejects(startQueued(cfg, "C"), /B is starting or may already have started in Rex/);

  updateState(cfg, (st) => {
    const blocker = st.queue.find((e: Bag) => e.name === "B");
    blocker.claim.dispatching = true;
    blocker.status = "failed";
  });
  assert.deepEqual(autoQueue(cfg, (_cfg, name) => released.push(name)), []);
  assert.deepEqual(released, ["Unrelated"]);
  await assert.rejects(startQueued(cfg, "C"), /B is starting or may already have started in Rex/);
  updateState(cfg, (st) => cancelQueued(st, "B"));
  assert.deepEqual(dueQueued(loadState(cfg)), []);
  updateState(cfg, (st) => putVerdict(st, "block:a2", "accepted", "", null, null));
  assert.deepEqual(dueQueued(loadState(cfg)).map((e) => e.name), ["C"]);
});

test("a legacy start remains uncertain after expiry until inspected and cancelled", async () => {
  const cfg: Bag = { ...defaults, name: "legacy", session: "legacy", _path: join(scratch, "legacy.json"), state: join(scratch, "legacy/state.json") };
  updateState(cfg, (st) => {
    Object.assign(st, state());
    st.verdicts["block:a"] = { verdict: "accepted", round: 0 };
    st.queue[0].status = "starting";
    st.queue[0].started_at = new Date().toISOString();
    st.queue.push(entry("Known failure", "block:a", { status: "failed" }));
    moveQueued(st, "C", 1);
  });
  assert.deepEqual(dueQueued(loadState(cfg)), []);
  assert.match(queueRows(loadState(cfg), []).find((r) => r.name === "B")!.error, /Check the Board and Rex before cancelling/);
  await assert.rejects(startQueued(cfg, "B"), /B is starting/);
  await assert.rejects(startQueued(cfg, "C"), /B is starting or may already have started in Rex/);

  updateState(cfg, (st) => {
    const blocker = st.queue.find((e: Bag) => e.name === "B");
    blocker.started_at = new Date(Date.now() - 11 * 60_000).toISOString();
  });
  assert.deepEqual(dueQueued(loadState(cfg)), []);
  await assert.rejects(startQueued(cfg, "B"), /B may have started in Rex/);
  await assert.rejects(startQueued(cfg, "C"), /B is starting or may already have started in Rex/);
  updateState(cfg, (st) => cancelQueued(st, "B"));
  assert.deepEqual(dueQueued(loadState(cfg)), []);
  updateState(cfg, (st) => putVerdict(st, "block:a", "accepted", "", null, null));
  assert.deepEqual(dueQueued(loadState(cfg)).map((e) => e.name), ["C"]);
});

test("a queued name resolves to the block it became; a block id follows switches", () => {
  const st = state();
  assert.equal(afterId(st, "B"), null);
  st.spawned["block:b"] = { name: "B", at: "2026-01-02T00:00:00Z" };
  assert.equal(afterId(st, "B"), "block:b");
  st.predecessors["block:a2"] = "block:a";
  st.spawned["block:a2"] = st.spawned["block:a"];
  assert.equal(afterId(st, "block:a"), "block:a2");
});

test("a queued name is no block yet, even when an older closed block had that name", () => {
  // `queue defer` queues a burst under the name of the block it closed: what waits for it must not see the old block.
  const st = state();
  st.archived["block:b-old"] = { name: "B", cwd: "/w/gone", closed_at: "2025-12-02T00:00:00Z" };
  st.verdicts["block:b-old"] = { verdict: "accepted", round: 0 };
  st.verdicts["block:a"] = { verdict: "accepted", round: 0 };
  assert.equal(afterId(st, "B"), null);
  assert.deepEqual(dueQueued(st).map((e) => e.name), ["B"]);
  st.queue[0].status = "starting";
  assert.deepEqual(dueQueued(st), []);
  // The block it starts as, made after it was queued, is what waits for it now.
  st.spawned["block:b"] = { name: "B", at: "2026-02-01T00:00:00Z" };
  assert.equal(afterId(st, "B"), "block:b");
});

test("--after a block that handed its checkout over waits for the burst that writes there now", () => {
  const st = state();
  st.spawned["block:a"].handed_to = "B";
  st.spawned["block:b"] = { name: "B", dir: "/w/repo-a", at: "2", handed_to: "D" };
  st.queue = [entry("D", "B")];
  // A queued successor: wait for it by name.
  assert.deepEqual(resolveAfter(st, [], "block:a"), ["D", "D"]);
  st.queue = [];
  st.spawned["block:d"] = { name: "D", dir: "/w/repo-a", at: "3" };
  assert.deepEqual(resolveAfter(st, [], "block:a"), ["block:d", "D"]);
  assert.deepEqual(resolveAfter(st, [{ id: "block:a", name: "A", role: "agent" }], "A"), ["block:d", "D"]);
  assert.throws(() => resolveAfter(st, [], "nobody"));
});

test("cancel hands a burst's followers to what it waited for; move reorders the line", () => {
  const st = state();
  assert.equal(cancelQueued(st, "b").name, "B");
  assert.deepEqual(st.queue.map((e: Bag) => [e.name, e.after]), [["C", "block:a"], ["D", "block:a"]]);
  assert.throws(() => cancelQueued(st, "nope"), /no queued burst named nope/);
  moveQueued(st, "D", 1);
  assert.deepEqual(st.queue.map((e: Bag) => e.name), ["D", "C"]);
  moveQueued(st, "D", 9);
  assert.deepEqual(st.queue.map((e: Bag) => e.name), ["C", "D"]);
  assert.throws(() => moveQueued(st, "C", 0), /position/);
  st.verdicts["block:a"] = { verdict: "accepted", round: 0 };
  assert.deepEqual(dueQueued(st).map((e) => e.name), ["C"]);
});

test("each queued burst shows on the checkout it will start in, through the bursts it follows", () => {
  const st = state();
  const rows = queueRows(st, [{ id: "block:a", top: "/w/repo-a", checkout: "/w/repo-a" }]);
  assert.deepEqual(rows.map((r) => [r.position, r.name, r.checkout]), [[1, "B", "/w/repo-a"], [2, "C", "/w/repo-a"], [3, "D", "/w/repo-a"]]);
  const offline = queueRows(st, []);
  assert.equal(offline[0]!.checkout, "/w/repo-a");
  const checkouts: Bag[] = [{ path: "/w/repo-a" }, { path: "/w/other" }];
  attachQueued(checkouts, rows);
  assert.deepEqual(checkouts.map((c) => c.queued), [["B", "C", "D"], []]);
  assert.match(queueLines(rows)[0]!, /B\s+queued\s+after block:a/);
});

test("a block that handed its checkout to a queued burst is no longer its writer", () => {
  const blocks = [
    { id: "a", name: "A", role: "agent", top: "/w/x", spawn: { dir: "/w/x", branch: "x", handed_to: "B" } },
    { id: "b", name: "B", role: "agent", top: "/w/x", spawn: { dir: "/w/x" } },
  ];
  const [row] = assemble({
    trees: new Map([["/w/x", [{ path: "/w/x", head: "1", branch: "x" }]]]),
    changes: new Map(),
    blocks,
    prs: [],
    repos: new Map(),
    exists: () => true,
  });
  assert.equal(row!.writer, "B");
  assert.equal(row!.writers, 1);
  assert.deepEqual(row!.helpers, ["A"]);
});

test("the engine marks a due burst starting once, and a failed start is kept with its error", () => {
  const cfg: Bag = { ...defaults, name: "q", session: "q", _path: join(scratch, "q.json"), state: join(scratch, "q/state.json") };
  updateState(cfg, (st) => Object.assign(st, state(), { verdicts: { "block:a": { verdict: "accepted", round: 0 } } }));
  const started: string[] = [];
  assert.deepEqual(autoQueue(cfg, (_c, name) => started.push(name)), ["B"]);
  assert.deepEqual(autoQueue(cfg, (_c, name) => started.push(name)), []);
  assert.deepEqual(started, ["B"]);
  assert.equal(loadState(cfg).queue[0].status, "starting");
  updateState(cfg, (st) => (st.queue[0].status = "queued"));
  autoQueue(cfg, () => {
    throw Error("no Rex");
  });
  const failed = loadState(cfg).queue[0];
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /no Rex/);
});

test("queue cancel and move work from the CLI without Rex", () => {
  const dir = join(scratch, "cli");
  mkdirSync(join(dir, "efforts"), { recursive: true });
  symlinkSync(process.execPath, join(dir, "node"));
  const state = join(dir, "e", "state.json");
  mkdirSync(join(dir, "e"));
  writeFileSync(join(dir, "efforts", "e.json"), JSON.stringify({ session: "e", state }));
  writeFileSync(state, JSON.stringify({ queue: [entry("B", "block:a"), entry("C", "block:a")] }));
  const env = { PATH: dir, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir };
  const cli = (...args: string[]) => execFileSync(join(root, "bin/rex-effort"), ["-e", "e", ...args], { env, encoding: "utf8" }).trim();
  assert.match(cli("queue", "move", "C", "1"), /^1 C /);
  assert.equal(cli("queue", "cancel", "B"), "cancelled B");
  assert.deepEqual(JSON.parse(cli("queue", "--json")).map((r: Bag) => r.name), ["C"]);
  assert.match(readFileSync(join(dir, "e", "actions.jsonl"), "utf8"), /queue_cancel/);
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
/** A `rex` on PATH that logs its calls and lists the blocks in `live`. */
function fakeRex(bin: string, live: string, calls: string) {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "rex"), `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(calls)}, args.join(" ") + "\\n");
    const file = ${JSON.stringify(live)};
    if (args[0] === "do") console.log(JSON.stringify({ blocks: JSON.parse(fs.readFileSync(file, "utf8")) }));
    else if (args[0] === "session" && args[1] === "list") console.log('{"sessions":[]}');
    else if (args[0] === "capture") console.log("screen");
    else if (args[0] === "block" && args[1] === "close") {
      const blocks = JSON.parse(fs.readFileSync(file, "utf8")).filter(block => block.block.block_id !== args.at(-1));
      const mutation = file + ".on-close";
      if (fs.existsSync(mutation)) {
        const effect = JSON.parse(fs.readFileSync(mutation, "utf8"));
        if (effect.file) fs.writeFileSync(effect.file, effect.text);
        if (effect.block) blocks.push(effect.block);
        fs.unlinkSync(mutation);
      }
      fs.writeFileSync(file, JSON.stringify(blocks));
    }`);
  chmodSync(join(bin, "rex"), 0o700);
  process.env.PATH = bin + ":" + process.env.PATH;
}
const block = (id: string, name: string, cwd: string, state = "idle") => ({
  block: { block_id: id, creator_name: "com.superlogical.terminal", label: "q/" + name, placement: "detached" },
  status: { records: [{ app: "claude", state }] },
  process: { foreground: { cwd, name: "claude" } },
});

test("a rejected round retries only when Rex demonstrably never began delivery", async () => {
  const dir = join(scratch, "verdict-delivery");
  const bin = join(dir, "bin"), rex = join(bin, "rex"), saved = rex + ".off";
  const snapshots = join(dir, "snapshots"), sent = join(dir, "sent"), fail = join(dir, "fail");
  const cfg: Bag = { ...defaults, name: "delivery", session: "session:delivery", _path: join(dir, "delivery.json"), state: join(dir, "state.json") };
  mkdirSync(bin, { recursive: true });
  writeFileSync(rex, `#!${process.execPath}
    const fs=require("node:fs"), args = process.argv.slice(2);
    if (args[0] === "do") {
      fs.appendFileSync(${JSON.stringify(snapshots)}, "read\\n");
      if (fs.readFileSync(${JSON.stringify(snapshots)}, "utf8") === "read\\nread\\n") fs.renameSync(${JSON.stringify(rex)}, ${JSON.stringify(saved)});
      console.log(JSON.stringify({blocks:${JSON.stringify([block("block:a", "A", ""), block("block:b", "B", "")])}}));
    } else if (args[0] === "send") {
      fs.appendFileSync(${JSON.stringify(sent)}, args[2] + "\\n");
      if (fs.existsSync(${JSON.stringify(fail)})) { console.error("Rex lost its reply"); process.exit(1); }
    }`, { mode: 0o700 });
  const originalPath = process.env.PATH;
  process.env.PATH = bin + ":/usr/bin:/bin";
  try {
    const reject = (id: string, expectedRound: number) => verdictCommand(cfg, "reject", id, "what is missing", {}, { expectedRound });
    // Recorded, so not a refusal: no `invalid_request` code.
    await assert.rejects(reject("block:a", 0), (e: Bag) => /recorded but never sent/.test(e.message) && e.code === undefined);
    assert.equal(loadState(cfg).verdicts["block:a"].delivery, "not_sent");
    assert.equal(workRound(loadState(cfg), "block:a").number, 1);
    assert.equal(existsSync(sent), false);
    renameSync(saved, rex);
    assert.match(await reject("block:a", 0), /^rejected A: what is missing \(sent to the block\)$/);
    assert.equal(loadState(cfg).verdicts["block:a"].delivery, "sent");
    assert.equal(workRound(loadState(cfg), "block:a").number, 1);
    assert.equal(actions(cfg).filter(row => row.action === "reject").length, 1);
    await assert.rejects(reject("block:a", 1), { code: "invalid_request", message: /already has a rejection/ });
    writeFileSync(fail, "");
    await assert.rejects(reject("block:b", 0), (e: Bag) => /did not confirm the rejection/.test(e.message) && e.code === undefined);
    assert.equal(loadState(cfg).verdicts["block:b"].delivery, "unknown");
    await assert.rejects(reject("block:b", 1), /did not confirm the previous rejection/);
    assert.equal(readFileSync(sent, "utf8"), "block:a\nblock:b\n");
  } finally { process.env.PATH = originalPath; }
});

test("an acceptance stops counting once the block is sent new work or says DONE again, past any log rotation", () => {
  const cfg: Bag = { ...defaults, name: "stale", session: "stale", _path: join(scratch, "stale.json"), state: join(scratch, "stale/state.json") };
  const accept = () => updateState(cfg, (s) => void putVerdict(s, successor(s, "block:a"), "accepted", "", null, null));
  updateState(cfg, (s) => void Object.assign(s, state()));
  accept();
  assert.deepEqual(dueQueued(loadState(cfg)).map((e) => e.name), ["B"]);
  // A send to another block, or one A made itself, leaves the acceptance standing.
  record(cfg, "send", { block: "block:x", by: "block:a", text: "hi" });
  assert.deepEqual(dueQueued(loadState(cfg)).map((e) => e.name), ["B"]);
  record(cfg, "send", { block: "block:a", text: "more work" });
  // Rotate the log twice over: the send is gone from it, the acceptance stays stale.
  for (let i = 0; i < 300; i++) record(cfg, "note", { text: "x".repeat(1000) });
  assert.ok(!actions(cfg, null).some((a) => a.action === "send" && a.block === "block:a"));
  assert.deepEqual(dueQueued(loadState(cfg)), []);
  accept();
  assert.deepEqual(dueQueued(loadState(cfg)).map((e) => e.name), ["B"]);
  record(cfg, "done", { by: "block:a", block: "block:a", text: "again" });
  assert.deepEqual(dueQueued(loadState(cfg)), []);
  // An old id maps forward across switches.
  updateState(cfg, (s) => void Object.assign(s.predecessors, { "block:a2": "block:a", "block:a3": "block:a2" }));
  accept();
  assert.deepEqual(dueQueued(loadState(cfg)).map((e) => e.name), ["B"]);
  record(cfg, "send", { block: "block:a2", text: "more" });
  assert.deepEqual(dueQueued(loadState(cfg)), []);
});

test("enqueue racing a handoff follows the new writer even after the predecessor is archived", () => {
  const dir = join(scratch, "enqueue-handoff");
  const cfg: Bag = { ...defaults, name: "race", session: "session:race", _path: join(dir, "race.json"), state: join(dir, "state.json") };
  const calls = join(dir, "calls");
  const snapshot = join(dir, "snapshot.json");
  const old = state();
  old.queue = [];
  old.verdicts["block:a"] = { verdict: "accepted", round: 0 };
  updateState(cfg, s => Object.assign(s, old));
  fakeRex(join(dir, "bin"), snapshot, calls);
  writeFileSync(snapshot, JSON.stringify([block("block:a", "A", dir)]));

  const now = structuredClone(old);
  now.archived["block:a"] = { name: "A", cwd: dir, handed_to: "B", handed_to_block: "block:b" };
  delete now.spawned["block:a"];
  now.spawned["block:b"] = { name: "B", dir, at: "2026-03-01T00:00:00Z" };
  const rex = join(dir, "bin", "rex");
  const script = readFileSync(rex, "utf8").replace('    if (args[0] === "do")',
    `    if (args[0] === "do") fs.writeFileSync(${JSON.stringify(cfg.state)}, ${JSON.stringify(JSON.stringify(now))});
    if (args[0] === "do")`);
  writeFileSync(rex, script);
  assert.equal(queueBurst(cfg, { name: "Next", after: "A", prompt: "Follow" }, null).after, "block:b");
  assert.deepEqual(dueQueued(loadState(cfg)), []);
});

test("a detached claim cannot use an old round, including after reconnect and reacceptance", async () => {
  const dir = join(scratch, "round-reconnect");
  const cfg: Bag = { ...defaults, name: "round", session: "round", _path: join(dir, "round.json"), state: join(dir, "state.json") };
  const id = "block:a";
  const done = () => record(cfg, "done", { by: id, block: id, text: "finished" });
  const accept = () => updateState(cfg, (s) => putVerdict(s, id, "accepted", "", null, null));
  updateState(cfg, (s) => Object.assign(s, state()));
  done();
  accept();
  const firstRound = workRound(loadState(cfg), id).number;
  done();
  assert.equal(workRound(loadState(cfg), id).number, firstRound);
  assert.equal(actions(cfg, null).filter(a => a.action === "done").length, 1);
  let token = "";
  assert.deepEqual(autoQueue(cfg, (_cfg, _name, claim) => { token = claim; }), ["B"]);
  record(cfg, "send", { block: id, text: "correction" });
  done();
  assert.deepEqual(dueQueued(loadState(cfg)), []);
  accept();
  await assert.rejects(startQueued(cfg, "B", token), /stays queued/);
  assert.equal(loadState(cfg).queue[0].status, "queued");
  let fresh = "";
  assert.deepEqual(autoQueue(cfg, (_cfg, _name, claim) => { fresh = claim; }), ["B"]);
  assert.notEqual(fresh, token);
  await assert.rejects(startQueued(cfg, "B", token), /no longer has this queue claim/);
  assert.equal(loadState(cfg).queue[0].claim.token, fresh);
});

test("a queued burst waits while the accepted block is working, and starts once it stops without a new accept", async () => {
  const dir = join(scratch, "busy"),
    live = join(dir, "blocks.json"),
    calls = join(dir, "calls");
  fakeRex(join(dir, "bin"), live, calls);
  // Sent new work from the app or the Board, which the action log does not see: A is working in its checkout again.
  writeFileSync(live, JSON.stringify([block("block:a", "A", dir, "working")]));
  writeFileSync(calls, "");
  const cfg: Bag = { ...defaults, name: "busy", session: "session:busy", _path: join(dir, "busy.json"), state: join(dir, "s/state.json") };
  updateState(cfg, (s) => Object.assign(s, state(), { verdicts: { "block:a": { verdict: "accepted", round: 0, at: "2026-03-01T00:00:00Z" } } }));
  updateState(cfg, (s) => (s.spawned["block:a"].dir = dir));
  await assert.rejects(startQueued(cfg, "B"), /A is working: B stays queued/);
  assert.equal(loadState(cfg).queue[0].status, "queued");
  assert.doesNotMatch(readFileSync(calls, "utf8"), /window new|block new/);
  // The engine leaves it alone while A works (no process per tick), and starts it once A stops.
  const started: string[] = [];
  assert.deepEqual(autoQueue(cfg, (_c, name) => started.push(name), ["block:a"]), []);
  assert.deepEqual(autoQueue(cfg, (_c, name) => started.push(name)), ["B"]);
});

test("the engine's tick starts due bursts, and one whose block turned out to be working goes back to queued", async () => {
  const dir = join(scratch, "tick"),
    live = join(dir, "blocks.json"),
    path = join(dir, "tick.json");
  fakeRex(join(dir, "bin"), live, join(dir, "calls"));
  writeFileSync(live, JSON.stringify([block("block:a", "A", dir, "working")]));
  writeFileSync(path, JSON.stringify({ session: "session:tick", state: join(dir, "s/state.json") }));
  const cfg = loadConfig(path);
  updateState(cfg, (s) => Object.assign(s, state(), { verdicts: { "block:a": { verdict: "accepted", round: 0, at: "2026-03-01T00:00:00Z" } } }));
  const tick = (aState: string) => autoAct(cfg, { agent_blocks: [], blocks: [{ id: "block:a", state: aState }], conf: {} }, detachMemo(), false);
  await tick("working");
  assert.equal(loadState(cfg).queue[0].status, "queued");
  // The engine saw A idle; the process it started finds A working: nothing starts and the burst is queued again.
  await tick("idle");
  assert.equal(loadState(cfg).queue[0].status, "starting");
  await until(() => loadState(cfg).queue[0].status !== "starting");
  assert.equal(loadState(cfg).queue[0].status, "queued");
});

test("accept starts the first burst queued after a block in its checkout, and the next one waits for that burst", async () => {
  const dir = join(scratch, "e2e"),
    repo = join(dir, "repo"),
    bid = "block:" + randomUUID(),
    statePath = join(dir, "e", "state.json");
  mkdirSync(join(dir, "efforts"), { recursive: true });
  mkdirSync(join(dir, "e"));
  symlinkSync(process.execPath, join(dir, "node"));
  execFileSync("git", ["init", "-q", "-b", "feature-a", repo]);
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  writeFileSync(
    join(dir, "efforts", "e.json"),
    JSON.stringify({
      session: "session:e2e",
      state: statePath,
      burst: {
        checkout_policy: { protected: [] },
        agents: { fixture: { cmd: "fake-harness", kind: "opencode" } },
        profiles: { fixture: { agent: "fixture", place: "dir" } },
        default: "fixture",
      },
    }),
  );
  writeFileSync(statePath, JSON.stringify({ spawned: { "block:a": { name: "A", dir: repo, branch: "feature-a", report: "/r/A.md", at: "1" } } }));
  writeFileSync(
    join(dir, "rex"),
    `#!${process.execPath}
    const args = process.argv.slice(2);
    let result = {};
    if (args[0] === "do") result = { blocks: ${JSON.stringify([block("block:a", "A", repo)])}, view: { windows: [] } };
    else if (args[0] === "window") {
      require("node:fs").appendFileSync(${JSON.stringify(join(dir, "created"))}, "created\\n");
      result = { block_ids: [${JSON.stringify(bid)}] };
    }
    else if (args.includes("process")) result = { foreground: { name: "fake-harness" } };
    else if (args.includes("format")) result = { content: "" };
    console.log(JSON.stringify(result));`,
  );
  chmodSync(join(dir, "rex"), 0o700);
  const server = createServer((peer) => peer.once("data", () => peer.end('{"running":true}\n')));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(address(bid, true), resolve));
  try {
    const cli = async (args: string[], env: Bag = {}) =>
      (await promisify(execFile)(join(root, "bin/rex-effort"), ["-e", "e", ...args], { env: { PATH: dir + ":/usr/bin:/bin", HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, ...env } })).stdout.trim();
    const saved = (): Bag => JSON.parse(readFileSync(statePath, "utf8"));
    assert.match(await cli(["burst", "do b", "--after", "A", "--name", "B", "--effort-level", "high", "--holds", "db:x"]), /^queued B after A/);
    assert.match(await cli(["burst", "do c", "--after", "A", "--name", "C"]), /^queued C after A/);
    await assert.rejects(cli(["accept", "A"], { REX_BLOCK: "block:a" }), /a block does not judge its own work/);
    const accepted = await Promise.all([cli(["accept", "A", "checked"]), cli(["accept", "A", "checked"])]);
    assert.equal(accepted.filter(line => line === "accepted A: checked; starting B").length, 1);
    // The block and its queue handoff are published in the same state update.
    await until(() => !!saved().spawned[bid] && !saved().queue.some((e: Bag) => e.name === "B"));
    const st = saved(),
      b = st.spawned[bid];
    assert.deepEqual([b.name, b.dir, b.after, b.branch, b.level], ["B", git(repo, "rev-parse", "--show-toplevel"), "A", "feature-a", "high"]);
    assert.deepEqual(st.holds[bid], ["db:x"]);
    assert.match(readFileSync(b.brief, "utf8"), /# Task\n\ndo b\n[\s\S]*A.*feature-a/);
    assert.equal(st.spawned["block:a"].handed_to, "B");
    assert.equal(readFileSync(join(dir, "created"), "utf8"), "created\n");
    assert.deepEqual(st.queue.map((e: Bag) => [e.name, e.after, e.status]), [["C", bid, "queued"]]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("--after takes no place of its own", () => {
  const cfg: Bag = { ...defaults, name: "f", session: "f", _path: join(scratch, "f.json"), state: join(scratch, "f/state.json") };
  for (const [k, flag] of [["dir", "--dir"], ["repo", "--repo"], ["branch", "--branch"], ["shared", "--shared"]])
    assert.throws(() => queueBurst(cfg, { after: "A", [k!]: "x" }, null), new RegExp(flag + " does not go with --after"));
});

test("a harness switch carries the acceptance to the block's new id", async () => {
  const { move } = await import("./switch.ts");
  const st: Bag = { ...state(), holds: {}, waited: {}, nudged: {}, answered: {}, done_seen: {}, pushed: {} };
  st.verdicts["block:a"] = { verdict: "accepted", round: 0, at: "2026-03-01T00:00:00Z" };
  move(st, "block:a", "block:a2");
  assert.equal(afterId(st, "block:a"), "block:a2");
  assert.deepEqual(dueQueued(st).map((e) => e.name), ["B"]);
});

test("a burst stuck starting shows as failed after 10 minutes, and a manual start waits for a fresh one", async () => {
  const st = state();
  const old = new Date(Date.now() - 11 * 60_000).toISOString();
  st.queue[0] = { ...st.queue[0], status: "starting", started_at: new Date().toISOString(), claim: { token: "new", predecessor: "block:a", round: 0 } };
  st.queue[1] = { ...st.queue[1], status: "starting", started_at: old, claim: { token: "old", predecessor: "block:a", round: 0 } };
  const rows = queueRows(st, []);
  assert.deepEqual(rows.map((r) => r.status), ["starting", "failed", "queued"]);
  assert.match(rows[1]!.error, /did not start/);
  const cfg: Bag = { ...defaults, name: "s", session: "s", _path: join(scratch, "s.json"), state: join(scratch, "s/state.json") };
  updateState(cfg, (s) => Object.assign(s, st));
  await assert.rejects(startQueued(cfg, "B"), /B is starting/);
  assert.equal(loadState(cfg).queue[0].status, "starting");
});

test("queue defer closes only an untouched burst, keeps what git would lose, and re-points what waited for it", async () => {
  const dir = join(scratch, "defer"),
    repo = join(dir, "repo"),
    bin = join(dir, "bin"),
    live = join(dir, "blocks.json"),
    calls = join(dir, "calls");
  fakeRex(bin, live, calls);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, ".gitignore"), "notes\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  const cfg: Bag = { ...defaults, name: "d", session: "session:d", _path: join(dir, "d.json"), state: join(dir, "d/state.json"), archive: join(dir, "archive") };
  const base = git(repo, "rev-parse", "HEAD");
  const setup = (name: string) => {
    const wt = join(dir, name);
    git(repo, "worktree", "add", "-q", "-b", name, wt);
    writeFileSync(live, JSON.stringify([block("block:" + name, name, wt), block("block:w", "W", repo)]));
    writeFileSync(calls, "");
    updateState(cfg, (s) => {
      for (const k of Object.keys(s)) delete s[k];
      Object.assign(s, {
        spawned: {
          ["block:" + name]: { name, dir: wt, branch: name, base_commit: base, task: "do " + name, skills_extra: ["./extra"], level: "high", at: "1" },
          "block:w": { name: "W", dir: repo, at: "1" },
        },
        holds: { ["block:" + name]: ["db:x", "port:1"] },
        queue: [entry("Y", "block:" + name, { after_name: name })],
      });
    });
    return wt;
  };
  const closed = () => readFileSync(calls, "utf8").includes("block close");
  const branchGone = (name: string) => !git(repo, "branch", "--list", name);

  // A wrong OTHER closes nothing; nor does waiting for what waits for it.
  let wt = setup("x1");
  await assert.rejects(deferBurst(cfg, "x1", "nobody"));
  await assert.rejects(deferBurst(cfg, "x1", "Y"), /x1 cannot wait for Y: Y waits for x1/);
  assert.equal(closed(), false);
  // Commits or changes of its own: it has started.
  writeFileSync(join(wt, "f"), "x");
  await assert.rejects(deferBurst(cfg, "x1", "W"), /uncommitted changes/);
  git(wt, "add", "f");
  git(wt, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "work");
  await assert.rejects(deferBurst(cfg, "x1", "W"), /commits of its own/);
  assert.equal(closed(), false);
  assert.equal(existsSync(wt), true);

  // An untouched burst: closed, worktree and branch gone, queued again; Y now waits for the queued x2.
  wt = setup("x2");
  assert.match(await deferBurst(cfg, "x2", "W"), /^closed x2 and queued it after W$/);
  assert.equal(closed(), true);
  assert.equal(existsSync(wt), false);
  assert.equal(branchGone("x2"), true);
  assert.deepEqual(loadState(cfg).queue.map((e: Bag) => [e.name, e.after]), [["Y", "x2"], ["x2", "block:w"]]);
  // It is the same burst: the skills, level and holds it was started with come along.
  assert.deepEqual(loadState(cfg).queue[1].args, { prompt: "do x2", task: "do x2", level: "high", skill: ["./extra"], holds: "db:x,port:1" });

  // Ignored files git status does not list: the block is closed and queued, its worktree and branch kept.
  wt = setup("x3");
  writeFileSync(join(wt, "notes"), "mine");
  assert.match(await deferBurst(cfg, "x3", "W"), /kept its worktree .*x3/);
  assert.equal(readFileSync(join(wt, "notes"), "utf8"), "mine");
  assert.equal(branchGone("x3"), false);

  wt = setup("ignored-before-capture");
  const shim = join(bin, "git");
  const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(shim, `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2);
    const file = ${JSON.stringify(join(wt, "notes"))};
    if (args[args.indexOf("-C") + 1] === ${JSON.stringify(wt)} && args.includes("ls-files") && args.includes("--ignored") && !fs.existsSync(file))
      fs.writeFileSync(file, "work saved just before the snapshot");
    const child = require("node:child_process").spawnSync(${JSON.stringify(realGit)}, args, { stdio: "inherit" });
    process.exit(child.status ?? 1);`, { mode: 0o700 });
  try {
    assert.match(await deferBurst(cfg, "ignored-before-capture", "W"), /kept its worktree.*it has ignored files/);
    assert.equal(readFileSync(join(wt, "notes"), "utf8"), "work saved just before the snapshot");
    assert.equal(branchGone("ignored-before-capture"), false);
  } finally { rmSync(shim); }

  wt = setup("racing-ignored");
  writeFileSync(live + ".on-close", JSON.stringify({ file: join(wt, "notes"), text: "new ignored work" }));
  assert.match(await deferBurst(cfg, "racing-ignored", "W"), /kept its worktree.*files changed during defer/);
  assert.equal(readFileSync(join(wt, "notes"), "utf8"), "new ignored work");
  assert.equal(branchGone("racing-ignored"), false);

  wt = setup("racing-block");
  writeFileSync(live + ".on-close", JSON.stringify({ block: block("block:new", "New user", wt, "working") }));
  assert.match(await deferBurst(cfg, "racing-block", "W"), /kept its worktree.*New user still works in it/);
  assert.equal(existsSync(wt), true);
  assert.equal(branchGone("racing-block"), false);

  // Another block works in its worktree (a --shared helper, or OTHER itself): the worktree stays.
  wt = setup("x4");
  writeFileSync(live, JSON.stringify([block("block:x4", "x4", wt), block("block:h", "H", wt, "working"), block("block:w", "W", repo)]));
  assert.match(await deferBurst(cfg, "x4", "W"), /^closed x4 and queued it after W; kept its worktree .*x4 and branch x4: H still works in it$/);
  assert.equal(existsSync(wt), true);
  wt = setup("x5");
  writeFileSync(live, JSON.stringify([block("block:x5", "x5", wt), block("block:w", "W", wt)]));
  assert.match(await deferBurst(cfg, "x5", "W"), /W still works in it$/);
  assert.equal(existsSync(wt), true);

  // Commits on its branch while the worktree sits elsewhere: the worktree goes, the branch and its commits stay.
  wt = setup("x6");
  git(wt, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "work");
  git(wt, "checkout", "-q", "--detach", base);
  await deferBurst(cfg, "x6", "W");
  assert.equal(existsSync(wt), false);
  assert.equal(branchGone("x6"), false);

  // A burst --fork: its fork's record goes with the worktree, so the name can be forked again.
  wt = setup("x8");
  updateState(cfg, (s) => {
    s.spawned["block:x8"].fork = "x8";
    s.forks = { x8: { name: "x8", path: wt, main: repo, branch: "x8", parent: repo, base: "main", base_commit: base, at: "1" }, other: { name: "other", path: "/elsewhere" } };
  });
  await deferBurst(cfg, "x8", "W");
  assert.equal(existsSync(wt), false);
  assert.deepEqual(Object.keys(loadState(cfg).forks), ["other"]);

  // An explicit handoff preserves both committed work and an active burst's unsaved checkout changes.
  wt = setup("x7");
  git(wt, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "work");
  const head = git(wt, "rev-parse", "HEAD");
  writeFileSync(join(wt, "draft.txt"), "keep my edit");
  writeFileSync(live, JSON.stringify([block("block:x7", "x7", wt, "working"), block("block:w", "W", repo)]));
  assert.match(await deferBurst(cfg, "x7", "W", true), /preserved its checkout/);
  assert.equal(git(wt, "rev-parse", "HEAD"), head);
  assert.equal(readFileSync(join(wt, "draft.txt"), "utf8"), "keep my edit");
  const queued = loadState(cfg).queue.find((entry: Bag) => entry.name === "x7");
  assert.equal(queued.deferredFrom.block, "block:x7");
  assert.ok(readFileSync(queued.args.brief, "utf8").includes(wt));
  assert.equal(queued.args.holds, undefined);
});

test("--after refuses the flags that name another checkout or part, before anything is read", () => {
  const cfg = { ...defaults, name: "flags", session: "flags", _path: "/x", state: join(scratch, "flags/state.json") };
  for (const [a, flag] of [[{ in: "/w" }, "--in"], [{ fork: true }, "--fork"], [{ replace: "A" }, "--replace"], [{ dir: "/w" }, "--dir"], [{ shared: true }, "--shared"]] as const)
    assert.throws(() => queueBurst(cfg, { after: "A", prompt: "x", ...a }, null), new RegExp(flag + " does not go with --after"));
  assert.throws(() => queueBurst(cfg, { after: "A", prompt: "x", as: "helper" }, null), /--as helper does not go with --after/);
});

test("a queued burst keeps its area, the human's approval and a brief read from stdin until it starts", () => {
  const dir = join(scratch, "carry"),
    live = join(dir, "blocks.json");
  fakeRex(join(dir, "bin"), live, join(dir, "calls"));
  writeFileSync(live, JSON.stringify([block("block:a", "A", dir)]));
  const cfg: Bag = { ...defaults, name: "carry", session: "session:carry", _path: join(dir, "carry.json"), state: join(dir, "s/state.json") };
  updateState(cfg, (s) => Object.assign(s, state(), { queue: [] }));
  const e = queueBurst(cfg, { after: "A", name: "N", brief: "-", owns: ["src/api"], approved: true, holds: "db:x", shared: false }, null, undefined, "# From stdin\n");
  assert.deepEqual([e.args.owns, e.args.approved, e.args.holds, e.args.shared], [["src/api"], true, "db:x", undefined]);
  assert.equal(e.args.brief, join(dir, "s/briefs/N.queued.md"));
  assert.equal(readFileSync(e.args.brief, "utf8"), "# From stdin\n");
});

test("a burst queued from the app keeps the app's wording for when it starts; one from the CLI keeps the CLI's", async () => {
  const { withAudience } = await import("./audience.ts");
  const dir = join(scratch, "audience"),
    live = join(dir, "blocks.json");
  fakeRex(join(dir, "bin"), live, join(dir, "calls"));
  writeFileSync(live, JSON.stringify([block("block:a", "A", dir)]));
  const cfg: Bag = { ...defaults, name: "audience", session: "session:audience", _path: join(dir, "audience.json"), state: join(dir, "s/state.json") };
  updateState(cfg, (s) => Object.assign(s, state(), { queue: [] }));
  const app = withAudience("app", () => queueBurst(cfg, { after: "A", name: "FromApp", prompt: "x" }, null));
  const cli = queueBurst(cfg, { after: "A", name: "FromCli", prompt: "x" }, null);
  assert.equal(app.args.audience, "app");
  assert.equal(cli.args.audience, undefined);
});

test("queue defer removes a worktree that holds only its bootstrap's copies, and frees a pinned checkout instead of removing it", async () => {
  assert.equal(deferKeeps([], null), false);
  assert.equal(deferKeeps(["notes"], null), true);
  assert.equal(deferKeeps([".env"], { copied: [".env"], setup: null }), false);
  assert.equal(deferKeeps([".env", "notes"], { copied: [".env"], setup: null }), true);
  assert.equal(deferKeeps([".env", "node_modules/"], { copied: [".env"], setup: "pnpm install" }), true, "a setup's output is not told from the block's");

  const dir = join(scratch, "defer2"),
    repo = join(dir, "repo"),
    live = join(dir, "blocks.json"),
    calls = join(dir, "calls");
  fakeRex(join(dir, "bin"), live, calls);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, ".gitignore"), ".env\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  const cfg: Bag = { ...defaults, name: "d2", session: "session:d2", _path: join(dir, "d2.json"), state: join(dir, "d2/state.json"), archive: join(dir, "archive") };
  const base = git(repo, "rev-parse", "HEAD");
  const setup = (name: string, over: Bag) => {
    const wt = join(dir, name);
    git(repo, "worktree", "add", "-q", "-b", name, wt);
    writeFileSync(join(wt, ".env"), "KEY=1\n");
    writeFileSync(live, JSON.stringify([block("block:" + name, name, wt), block("block:w", "W", repo)]));
    updateState(cfg, (s) => {
      for (const k of Object.keys(s)) delete s[k];
      Object.assign(s, { spawned: { ["block:" + name]: { name, dir: wt, branch: name, base_commit: base, task: "do " + name, at: "1", ...over }, "block:w": { name: "W", dir: repo, at: "1" } }, queue: [] });
    });
    return wt;
  };
  // Bootstrapped with a copy only: nothing of the block's own is there, so the worktree and branch go.
  let wt = setup("b1", { bootstrap: { copied: [".env"], setup: null } });
  assert.match(await deferBurst(cfg, "b1", "W"), /^closed b1 and queued it after W$/);
  assert.equal(existsSync(wt), false);
  assert.equal(git(repo, "branch", "--list", "b1"), "");
  // A pinned checkout is freed: it stays, detached, and only the burst's branch goes.
  wt = setup("p1", { pinned: true });
  assert.match(await deferBurst(cfg, "p1", "W"), /^closed p1 and queued it after W/);
  assert.equal(existsSync(join(wt, ".env")), true);
  assert.equal(git(wt, "branch", "--show-current"), "");
  assert.equal(git(repo, "branch", "--list", "p1"), "");

  // The pinned checkout's base can begin tracking an existing ignored file.
  wt = setup("p2", { pinned: true });
  writeFileSync(join(repo, ".env"), "tracked config\n");
  git(repo, "add", "-f", ".env");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "track config");
  git(repo, "remote", "add", "origin", repo);
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  assert.match(await deferBurst(cfg, "p2", "W"), /kept its worktree.*overwritten/);
  assert.equal(readFileSync(join(wt, ".env"), "utf8"), "KEY=1\n");
  assert.equal(git(wt, "branch", "--show-current"), "p2");
});
