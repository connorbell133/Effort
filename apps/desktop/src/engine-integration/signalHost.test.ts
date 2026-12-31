import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { serveLink } from "../../../../engine/node/src/node/engineClient.ts";

const node = process.execPath;
const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
const exec = promisify(execFile);
const block = "block:abc";
const marked = "block:def";
const spawnedShell = "block:123";
const ordinaryShell = "block:456";
const effort = "Fixture";

async function eventually(check: () => unknown | Promise<unknown>, expectation: string) {
  const deadline = Date.now() + 10_000;
  do {
    if (await check()) return;
    await delay(30);
  } while (Date.now() < deadline);
  throw Error("Timed out waiting for " + expectation);
}

test("hosted signals retain caller context, timeouts and delivery boundaries", { timeout: 35_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-signals-"));
  const state = join(dir, "state.json");
  const calls = join(dir, "rex-calls.jsonl");
  const reads = join(dir, "reads");
  const typing = join(dir, "typing");
  const captures = join(dir, "captures");
  const captureFails = join(dir, "capture-fails");
  const staleLine = join(dir, "stale-line");
  const markers = join(dir, "markers");
  const shellMarkers = join(dir, "shell-markers");
  const observedMarker = join(dir, "observed-marker");
  const pausedSend = join(dir, "paused-send");
  const releaseSend = join(dir, "release-send");
  const port = join(dir, "serve.sock");
  const daemonPid = join(dir, "daemon-pid");
  const env = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir + ":/usr/bin:/bin" };
  const agentEnv = { ...env, REX_BLOCK: block };
  mkdirSync(join(dir, "efforts"));
  writeFileSync(join(dir, "efforts", effort + ".json"), JSON.stringify({
    session: effort, state, interval: 1, auto_detach: false, notify_orchestrator: false, nudge_max: 0,
  }));
  writeFileSync(state, JSON.stringify({
    spawned: { [block]: { name: "Caller", dir }, [marked]: { name: "Recipient", dir }, [spawnedShell]: { name: "Plain command", dir } },
  }));
  writeFileSync(join(dir, "rex"), `#!${node}
    const fs = require("node:fs");
    const a = process.argv.slice(2);
    const sid = "session:fixture";
    const blocks = [${JSON.stringify(block)}, ${JSON.stringify(marked)}, ${JSON.stringify(spawnedShell)}, ${JSON.stringify(ordinaryShell)}];
    const names = ["Caller", "Recipient", "Plain command", "Ordinary shell"];
    const sessions = { sessions: [{ label: ${JSON.stringify(effort)}, session_id: sid }] };
    const proc = { argv0: "opencode", name: "opencode", cwd: ${JSON.stringify(dir)} };
    const marker = (path = ${JSON.stringify(markers)}) => {
      try { return fs.readFileSync(path, "utf8"); }
      catch (error) { if (error.code !== "ENOENT") throw error; return ""; }
    };
    const shellMarker = () => marker(${JSON.stringify(shellMarkers)});
    const snap = query => query?.name !== undefined ? { sid, here: sid } : { sid, view: { windows: [] },
      blocks: blocks.filter(id => !query?.only || id === query.only).map((id) => ({
        block: { block_id: id, creator_name: "com.superlogical.terminal", label: names[blocks.indexOf(id)], placement: "detached" },
        process: { foreground: blocks.indexOf(id) < 2 ? proc : { ...proc, argv0: "bash", name: "bash" } },
        screen: { content: id === blocks[1] ? marker() : blocks.indexOf(id) >= 2 ? shellMarker() : "" },
        status: { records: blocks.indexOf(id) < 2 ? [{ app: "opencode", state: "working" }] : [] },
      })),
    };
    if (a.includes("--all")) {
      const { fifo } = JSON.parse(a.at(-1));
      let announced = "";
      let announcedShell = "";
      setInterval(() => {
        const current = marker();
        if (current !== announced) {
          announced = current;
          console.log(JSON.stringify({ event: "terminal.program_status_changed", session: sid, block: blocks[1] }));
        }
        const currentShell = shellMarker();
        if (currentShell !== announcedShell) {
          announcedShell = currentShell;
          for (const block of blocks.slice(2)) console.log(JSON.stringify({ event: "terminal.program_status_changed", session: sid, block }));
        }
      }, 20).unref();
      require("node:readline").createInterface({ input: fs.createReadStream(fifo) }).on("line", line => {
        const q = JSON.parse(line);
        const result = q.method === "session.list" ? sessions : q.method === "process" ? { foreground: proc } : snap(q.args);
        const observed = q.op === "snap" && result.blocks?.find(row => row.block.block_id === blocks[1])?.screen.content;
        if (observed) fs.appendFileSync(${JSON.stringify(observedMarker)}, JSON.stringify(observed) + "\\n");
        console.log(JSON.stringify({ id: q.id, result }));
      });
    } else if (a[0] === "session") console.log(JSON.stringify(sessions));
    else if (a[0] === "do") {
      const query = JSON.parse(a.at(-1));
      if (query.sid) fs.appendFileSync(${JSON.stringify(reads)}, "snapshot\\n");
      console.log(JSON.stringify(snap(query)));
    } else if (a[0] === "send" || a[0] === "send-key") {
      fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: a, parent: process.ppid }) + "\\n");
      if (a.includes("Rex reply lost")) process.exit(1);
      if (a.includes("Paused host send") || a.includes("Paused local send")) {
        fs.writeFileSync(${JSON.stringify(pausedSend)}, "");
        setInterval(() => { if (fs.existsSync(${JSON.stringify(releaseSend)})) process.exit(0); }, 20);
      }
      if (a.includes("Host reply lost")) {
        process.kill(Number(fs.readFileSync(${JSON.stringify(daemonPid)}, "utf8")), "SIGKILL");
      }
    } else if (a.includes("capture")) {
      if (fs.existsSync(${JSON.stringify(captureFails)})) { console.error("no screen"); process.exit(1); }
      const stale = fs.existsSync(${JSON.stringify(staleLine)});
      if (stale) fs.rmSync(${JSON.stringify(staleLine)});
      const draft = stale || fs.existsSync(${JSON.stringify(typing)});
      fs.appendFileSync(${JSON.stringify(captures)}, "capture\\n");
      console.log(draft ? "❯ draft text" : "");
    }
    else console.log("{}");
  `, { mode: 0o700 });

  const daemon = spawn(node, [cli, "serve", "--daemon"], { env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  daemon.stderr.on("data", chunk => { stderr += String(chunk); });
  const exited = once(daemon, "exit");
  writeFileSync(daemonPid, String(daemon.pid));
  const connection = serveLink({ start: () => createConnection(port), engine: "typescript", onEvent() {}, onState() {} });
  t.after(async () => {
    connection.stop();
    writeFileSync(releaseSend, "");
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill("SIGTERM");
    if (!await Promise.race([exited.then(() => true), delay(1500, false, { ref: false })])) daemon.kill("SIGKILL");
    await exited;
    rmSync(dir, { recursive: true, force: true });
  });
  await eventually(() => {
    if (daemon.exitCode != null) throw Error(stderr);
    return existsSync(port);
  }, "the daemon socket");
  connection.start();
  await eventually(connection.up, "the Rex connection");
  await connection.requestEngine("board", { effort });
  const args = (...words: string[]) => [cli, "-e", effort, ...words];
  const run = (...words: string[]) => exec(node, args(...words), { env: agentEnv });
  const lines = (path: string) => existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean) : [];
  const sent = () => lines(calls).map(line => JSON.parse(line));
  const actions = () => lines(join(dir, "actions.jsonl")).map(line => JSON.parse(line));

  assert.match((await run("ask", "May I continue?")).stdout, /Caller/);
  assert.match((await run("done", "Finished fixture")).stdout, /Caller/);
  assert.deepEqual(actions().filter(row => row.block === block).map(row => [row.action, row.by]),
    [["ask", block], ["done", block]]);
  await assert.rejects(connection.requestEngine("signal.ask", { effort, block: "block:missing", text: "invalid target" }), /not in Fixture/);
  await assert.rejects(run("wait", "Recipient", "--until", "ask", "--timeout", "0"), { code: 124, message: /timeout: Recipient/ });

  const oldReads = lines(reads).length;
  const waiter = spawn(node, args("wait", "Recipient", "--until", "ask", "--timeout", "30"), { env, stdio: "ignore" });
  const waited = once(waiter, "exit");
  await eventually(() => lines(reads).length > oldReads, "a hosted wait observation");
  waiter.kill("SIGINT");
  assert.deepEqual(await waited, [130, null]);
  const cancelledReads = lines(reads).length;
  await delay(2200);
  assert.equal(lines(reads).length, cancelledReads, "the host stopped polling after the CLI disconnected");

  writeFileSync(typing, "");
  await assert.rejects(run("send", "Recipient", "--queue", "--timeout", "0", "Unsent"), {
    code: 124, message: /unsent text.*nothing sent/,
  });
  // The app's send refuses the same draft, as an error: a result would say it may have been sent.
  let checkpoint = lines(captures).length;
  await assert.rejects(connection.requestEngine("block.send", { effort, block: marked, text: "Over a draft" }), {
    code: "operation_failed", message: /Recipient has unsent text/,
  });
  assert.equal(lines(captures).length, checkpoint + 2, "a draft is looked at once more, then refused");
  // A failed look at the block says so too, or the app calls it an unconfirmed delivery.
  writeFileSync(captureFails, "");
  await assert.rejects(connection.requestEngine("block.send", { effort, block: marked, text: "No screen" }), /capture.*Nothing was sent\.$/s);
  rmSync(captureFails);
  await assert.rejects(connection.requestEngine("block.send", { effort, block: "block:gone", text: "No block" }),
    /no longer in Fixture\. Nothing was sent\.$/);
  assert.equal(sent().length, 0);
  checkpoint = lines(captures).length;
  const queued = spawn(node, args("send", "Recipient", "--queue", "--timeout", "30", "Cancelled send"), {
    env: agentEnv, stdio: "ignore",
  });
  const cancelled = once(queued, "exit");
  await eventually(() => lines(captures).length > checkpoint, "the queue's draft guard");
  queued.kill("SIGINT");
  assert.deepEqual(await cancelled, [130, null]);
  rmSync(typing);
  await delay(2200);
  assert.equal(sent().length, 0, "clearing the old draft cannot dispatch a cancelled send");

  const locks = join(dir, "work-locks");
  mkdirSync(locks, { recursive: true });
  const lock = join(locks, createHash("sha256").update(marked).digest("hex") + ".lock");
  const perl = 'open(my $f, ">>", $ARGV[0]) or die $!; flock($f, 2) or die $!; $|=1; print "ready"; alarm 12; <STDIN>;';
  const holder = spawn("/usr/bin/perl", ["-e", perl, lock]);
  const unlocked = once(holder, "exit");
  t.after(() => holder.stdin.end());
  await once(holder.stdout, "data");
  checkpoint = lines(captures).length;
  const messages = run("send", "Recipient", "--queue", "--timeout", "30", "Typed CLI message");
  await eventually(() => lines(captures).length > checkpoint, "the next send's first draft guard");
  // The prompt was clear at the first guard but the user starts drafting while work is locked.
  writeFileSync(typing, "");
  holder.stdin.end();
  await unlocked;
  await eventually(() => lines(captures).length > checkpoint + 1, "the guarded read after work-lock acquisition");
  assert.equal(sent().length, 0, "a newly typed draft must survive the queued launch");
  rmSync(typing);
  assert.match((await messages).stdout, /sent to Recipient/);

  const stalled = connection.requestEngine("block.send", { effort, block: marked, text: "Paused host send" }).catch(error => error);
  await eventually(() => existsSync(pausedSend), "the app send holding its work lock");
  // Both markers appeared while the same block's send was in flight.
  writeFileSync(markers, "DONE: Verified fixture\nDONE: Verified fixture");
  await eventually(() => existsSync(observedMarker), "the daemon's snapshot of the marker");
  await delay(150);
  const ping = await Promise.race([
    connection.request<{ runtime: string }>("ping"),
    delay(1000, null, { ref: false }),
  ]);
  assert.equal(ping?.runtime, "typescript", "the daemon remains responsive while the send holds the work lock");
  assert.equal(actions().filter(row => row.block === marked && row.action === "done").length, 0);
  rmSync(markers); // a later screen observation alone cannot recover the captured marker
  writeFileSync(releaseSend, "");
  assert.deepEqual(await stalled, { status: "delivered", message: "Message sent." });
  await eventually(() => actions().some(row => row.block === marked && row.action === "done"), "the deferred screen signal");
  assert.equal(actions().filter(row => row.block === marked && row.action === "done").length, 1);

  rmSync(pausedSend);
  rmSync(releaseSend);
  const delivery = run("send", "Recipient", "--force", "--", "Paused local send");
  // A CLI send appends a send action when Rex finishes. The captured screen is still from the preceding work.
  await eventually(() => existsSync(pausedSend), "the local send holding its work lock");
  writeFileSync(markers, "DONE: Previous task");
  const oldObservations = () => lines(observedMarker).filter(line => line.includes("Previous task")).length;
  await eventually(() => oldObservations() > 0, "a snapshot of the previous DONE before delivery");
  await delay(150);
  writeFileSync(releaseSend, "");
  await delivery;
  await assert.rejects(run("wait", "Recipient", "--until", "done", "--timeout", "0"), { code: 124 });
  await eventually(() => oldObservations() > 1, "another snapshot of the unchanged previous DONE");
  assert.equal(actions().filter(row => row.action === "done" && row.text === "Previous task").length, 0);
  await assert.rejects(run("wait", "Recipient", "--until", "done", "--timeout", "0"), { code: 124 });
  writeFileSync(markers, "DONE: Genuine completion after delivery");
  assert.match((await run("wait", "Recipient", "--until", "done", "--timeout", "4")).stdout, /Genuine completion after delivery/);
  assert.equal(actions().filter(row => row.action === "done" && row.text === "Genuine completion after delivery").length, 1);

  writeFileSync(shellMarkers, "DONE: Plain command finished");
  assert.match((await run("wait", "Plain command", "--until", "done", "--timeout", "4")).stdout, /Plain command finished/);
  await assert.rejects(run("wait", "Ordinary shell", "--until", "done", "--timeout", "0"), { code: 124 });
  writeFileSync(shellMarkers, "NEEDS YOU: Plain command needs input");
  assert.match((await run("wait", "Plain command", "--until", "ask", "--timeout", "4")).stdout, /Plain command needs input/);
  await assert.rejects(run("wait", "Ordinary shell", "--until", "ask", "--timeout", "0"), { code: 124 });
  assert.deepEqual(actions().filter(row => row.block === spawnedShell).map(row => row.action), ["done", "ask"]);
  assert.equal(actions().some(row => row.block === ordinaryShell), false);
  const board = await connection.requestEngine("board", { effort });
  assert.deepEqual(board.blocks.filter(row => [spawnedShell, ordinaryShell].includes(row.id)).map(row => row.role), ["shell", "shell"]);

  assert.deepEqual(sent().map(row => row.args[0]), ["send", "send-key", "send", "send-key", "send", "send-key"]);
  assert.equal(sent().filter(row => row.args.includes("Paused host send")).length, 1);
  assert.ok(sent().every(row => row.parent === daemon.pid), "the CLI let the host own delivery");
  assert.deepEqual(actions().find(row => row.action === "send")?.source, { host: "local", effort, block });
  // Right after a send the screen can still show the line that was just submitted.
  writeFileSync(staleLine, "");
  assert.equal((await connection.requestEngine("block.send", { effort, block: marked, text: "Second quick send" })).status, "delivered");
  assert.equal(existsSync(staleLine), false);
  assert.deepEqual(sent().splice(6).map(row => row.args[0]), ["send", "send-key"]);
  const ambiguous = await connection.requestEngine("block.send", { effort, block: marked, text: "Rex reply lost" });
  assert.equal(ambiguous.status, "unknown");
  assert.match(ambiguous.message, /could not confirm delivery/);
  assert.deepEqual(sent().splice(8).map(row => row.args[0]), ["send"],
    "an uncertain write never sends Enter or retries");
  await assert.rejects(run("send", "Recipient", "--force", "--", "Host reply lost"), /could not confirm delivery/);
  assert.deepEqual(await exited, [null, "SIGKILL"]);
  assert.equal(sent().filter(row => row.args.includes("Host reply lost")).length, 1, "the CLI did not fall back after loss of the host reply");
});
