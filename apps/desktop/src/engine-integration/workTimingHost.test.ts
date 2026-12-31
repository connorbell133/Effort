import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { serveLink } from "../../../../engine/node/src/node/engineClient.ts";
import { readWorkTiming } from "../../../../engine/node/src/engine/workTiming.ts";

test("the owning host durably records normalized timing without writing on each Rex event", { timeout: 20_000 }, async t => {
  const dir = mkdtempSync("/tmp/effort-timing-host-");
  const socket = join(dir, "serve.sock"), cfg = { state: join(dir, "state.json") };
  const timing = cfg.state + ".work-timing.json", status = join(dir, "status");
  const env = { HOME: dir, PATH: dir + ":" + process.env.PATH, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir };
  const startedAt = Date.now();
  // A write in place truncates first, so the fake Rex could report an empty state, which timing
  // correctly records as unknown. Replace the file whole: Rex only ever reports a complete state.
  const setStatus = (state: string) => {
    writeFileSync(status + ".next", state);
    renameSync(status + ".next", status);
  };
  mkdirSync(join(dir, "efforts"));
  writeFileSync(join(dir, "efforts", "Timing.json"), JSON.stringify({
    session: "Timing", state: cfg.state, interval: 600, auto_detach: false, notify_orchestrator: false, nudge_max: 0,
  }));
  writeFileSync(cfg.state, JSON.stringify({ spawned: { "block:worker": { at: new Date(startedAt).toISOString(), name: "Private worker" } } }));
  setStatus("working");
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2), file = ${JSON.stringify(status)};
    const sid = "session:timing";
    const send = value => console.log(JSON.stringify(value));
    const sessions = () => ({ sessions: fs.existsSync(file + ".absent") ? [] : [{ session_id: sid, label: "Timing" }] });
    const snap = () => fs.readFileSync(file, "utf8") === "unavailable" ? { blocks: [], gone: true }
      : ({ sid, view: { windows: [] }, blocks: [{
      block: { block_id: "block:worker", creator_name: "com.superlogical.terminal", label: "Private worker", placement: "detached" },
      status: { records: [{ app: "claude", state: fs.readFileSync(file, "utf8") }] },
      process: { foreground: { cwd: ${JSON.stringify(dir)}, name: "claude" } },
      screen: { content: "private terminal text" },
    }] });
    if (args.includes("--all")) {
      const { fifo } = JSON.parse(args.at(-1));
      const path = require("node:path");
      fs.watch(path.dirname(file), (_, name) => name === path.basename(file) && send(fs.readFileSync(file, "utf8") === "unavailable"
        ? { event: "session_view_changed", session: sid }
        : { event: "terminal.program_status_changed", session: sid, block: "block:worker" }));
      require("node:readline").createInterface({ input: fs.createReadStream(fifo) }).on("line", line => {
        const q = JSON.parse(line);
        send({ id: q.id, result: q.method === "session.list" ? sessions() : snap() });
      });
    } else if (args[0] === "do") send(snap());
    else if (args[0] === "session") send(sessions());
    else send({});
  `, { mode: 0o700 });
  const entry = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const daemon = spawn(process.execPath, [entry, "serve", "--daemon"], { cwd: dir, env, stdio: ["ignore", "ignore", "pipe"] });
  let errors = "";
  daemon.stderr?.on("data", (bytes) => { errors += bytes.toString(); });
  const exited = once(daemon, "exit");
  const client = serveLink({
    start: () => createConnection(socket), engine: "typescript", onEvent() {}, onState() {},
  });
  t.after(async () => {
    client.stop();
    if (daemon.exitCode === null) daemon.kill("SIGTERM");
    await exited;
    rmSync(dir, { recursive: true, force: true });
  });
  const until = async (sample: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 150; i++) {
      if (await sample()) return;
      await delay(30);
    }
    throw Error("The timing fixture did not observe the expected state. " + errors);
  };
  await until(() => existsSync(socket));
  client.start();
  await until(client.up);
  const board = () => client.requestEngine("board", { effort: "Timing" });
  await until(async () => (await board()).blocks[0]?.state === "working");
  await until(() => existsSync(timing));
  const firstWrite = statSync(timing, { bigint: true }).mtimeNs;
  appendFileSync(join(dir, "actions.jsonl"), JSON.stringify({
    action: "ask", at: new Date().toISOString(), by: "block:worker", block: "block:worker", text: "private question",
  }) + "\n");
  // Give the fixture a measured working interval before the next observation.
  await delay(100);
  setStatus("idle");
  await until(async () => {
    const home = await board();
    return home.blocks[0]?.state === "idle" && home.inbox.some(item => item.kind === "ask" && item.text === "private question");
  });
  await delay(100);
  setStatus("working");
  await until(async () => (await board()).blocks[0]?.state === "working");
  await delay(100);
  setStatus("unavailable");
  await until(async () => (await board()).blocks.length === 0);
  assert.equal(statSync(timing, { bigint: true }).mtimeNs, firstWrite, "Rex events share a batched write");
  daemon.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null], errors);

  const report = readWorkTiming(cfg, { from: startedAt, to: Date.now() });
  assert.equal(report.coverage.bursts, 1);
  assert.equal(report.coverage.ongoing, 1);
  assert.ok(report.coverage.observedMs > 0);
  assert.ok((report.work.working.meanMs ?? 0) > 0);
  assert.ok((report.work.waiting.meanMs ?? 0) > 0);
  assert.equal(report.asks.duration.n, 1);
  const persisted = readFileSync(timing, "utf8");
  for (const privateValue of ["block:worker", "Private worker", "private terminal text", "private question", dir])
    assert.equal(persisted.includes(privateValue), false);

  writeFileSync(status + ".absent", "");
  const restarted = spawn(process.execPath, [entry, "serve", "--daemon"], { cwd: dir, env, stdio: "ignore" });
  const restartedExit = once(restarted, "exit");
  try {
    await until(() => readWorkTiming(cfg, { from: startedAt, to: Date.now() }).coverage.ongoing === 0);
    const closed = readWorkTiming(cfg, { from: startedAt, to: Date.now() });
    assert.equal(closed.coverage.observedMs, report.coverage.observedMs);
    assert.equal(closed.coverage.bursts, 1);
  } finally {
    restarted.kill("SIGTERM");
    await restartedExit;
  }
});
