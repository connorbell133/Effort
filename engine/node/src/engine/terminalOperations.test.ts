import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Harness } from "../adapters/harness/index.ts";

test("terminal operations scope reads and persist only one effect for a mutation ID", async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-terminal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, "state");
  const config = join(dir, "config");
  const log = join(dir, "rex.log");
  process.env.REX_EFFORT_HOME = config;
  process.env.REX_EFFORT_STATE = state;
  process.env.PATH = dir + ":" + process.env.PATH;
  writeFileSync(log, "");
  writeFileSync(join(dir, "rex"), "#!" + process.execPath + "\n" + `
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
const reply = value => console.log(JSON.stringify(value));
const sid = "session:terminal";
const block = (id, placement) => ({
  block: { block_id: id, label: id.slice(6), creator_name: "com.superlogical.terminal", placement },
  status: { records: [{ app: "codex", state: "working" }] }
});
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "session") reply({ sessions: [{ session_id: sid, label: "Fixture" }] });
else if (args[0] === "do") reply({ sid, view: { windows: [] }, blocks: [block("block:agent", "detached"), block("block:second", "placed")] });
else if (args[0] === "capture") console.log("first\\nsecond\\nthird");
else if (args[0] === "window") reply({ block_ids: [args[1] === "new" && args[2] === "service" ? "block:service" : "block:anchor"] });
else if (["block", "api", "send-key"].includes(args[0])) reply({});
else throw new Error("Unexpected fixture command " + JSON.stringify(args));
`, { mode: 0o700 });

  mkdirSync(join(config, "efforts"), { recursive: true });
  mkdirSync(join(state, "Fixture"), { recursive: true });
  mkdirSync(join(state, "Other"), { recursive: true });
  const archiveScreen = join(dir, "archived.txt");
  writeFileSync(archiveScreen, "old line\nsaved line\n");
  const transcript = join(dir, "fixture.jsonl");
  const line = (uuid: string, text: string) => JSON.stringify({ uuid, type: "user", message: { content: text } }) + "\n";
  writeFileSync(transcript, line("first", "First prompt"));
  const archiveState = { "block:archived": { screen: archiveScreen } };
  writeFileSync(join(config, "efforts", "Fixture.json"), JSON.stringify({ session: "Fixture", port_range: [37000, 37100] }));
  writeFileSync(join(state, "Fixture", "state.json"), JSON.stringify({
    archived: archiveState,
    predecessors: { "block:agent": "block:previous-agent" },
    transcripts: { "block:second": { session_id: "fixture-session", kind: "claude", transcript_path: transcript } },
    spawned: { "block:agent": { name: "agent" }, "block:second": { name: "second" } },
  }));
  writeFileSync(join(state, "Other", "state.json"), JSON.stringify({
    transcripts: { "block:agent": { session_id: "other-session", kind: "claude", transcript_path: join(dir, "outside.jsonl") } },
  }));
  const { runWorkflowOperation, approveTerminal } = await import("./terminalOperations.ts");
  const { createTerminalLive } = await import("./terminalLive.ts");
  const { runWorkflowOperation: checkout } = await import("./checkoutOperations.ts");
  const { resolveCaller } = await import("./configReads.ts");
  const { acquireLock, loadConfig } = await import("./core.ts");
  const { operationFingerprint, operationJournal } = await import("./operationJournal.ts");
  const { createTerminalHistoryReader } = await import("./terminalHistoryWorker.ts");
  const history = createTerminalHistoryReader();
  t.after(() => history.close());
  const run = runWorkflowOperation;
  const scope = { effort: "Fixture" };
  const selected = { ...scope, block: "block:agent" };
  assert.deepEqual(resolveCaller(selected), selected);
  assert.deepEqual(resolveCaller({ ...scope, block: "block:outside" }), scope);
  writeFileSync(join(config, "efforts", "Closed.json"), JSON.stringify({ session: "Closed" }));
  assert.deepEqual(resolveCaller({ effort: "Closed", block: "block:agent" }), { effort: "Closed" });
  assert.deepEqual(await run("terminal.capture", { ...selected, lines: 2 }), { block: "block:agent", text: "second\nthird" });
  assert.deepEqual(await run("terminal.capture", { ...scope, block: "block:archived", lines: 1 }), { block: "block:archived", text: "saved line" });
  assert.deepEqual((await history.query({ ...selected, query: { limit: 1 } })).messages, []);
  const versionedHistory = { ...scope, block: "block:second" };
  const firstPage = await history.query(versionedHistory);
  assert.deepEqual(firstPage.messages.map(row => row.text), ["First prompt"]);
  appendFileSync(transcript, line("second", "New prompt"));
  const delta = await history.query({ ...versionedHistory, query: { log: firstPage.log, rev: firstPage.rev } });
  assert.equal(delta.log, firstPage.log);
  assert.deepEqual(delta.messages.map(row => row.text), ["New prompt"]);
  const replacement = createTerminalHistoryReader();
  t.after(() => replacement.close());
  const refreshed = await replacement.query({ ...versionedHistory, query: { log: delta.log, rev: delta.rev } });
  assert.notEqual(refreshed.log, delta.log);
  assert.deepEqual(refreshed.messages.map(row => row.text), ["First prompt", "New prompt"]);
  await assert.rejects(run("terminal.capture", { ...scope, block: "block:absent", lines: 2 }), /absent from this effort/);

  const keys = { ...selected, keys: ["enter"], requestId: "single-key" };
  await assert.rejects(run("terminal.key", { ...keys, block: "block:previous-agent", requestId: "stale-key-target" }), /absent from this effort/);
  const applied = await run("terminal.key", keys);
  assert.equal((applied as { status: string }).status, "done");
  assert.deepEqual(await run("terminal.key", keys), applied);
  await assert.rejects(run("terminal.key", { ...keys, keys: ["esc"] }), /different input/);
  assert.deepEqual(await run("terminal.place", { ...scope, requestId: "placement" }), { status: "done", value: { moved: ["agent"] } });

  const stalePrompt = { ...selected, requestId: "stale-prompt", kind: "codex-hooks", label: "Review hooks" } as const;
  assert.deepEqual(await run("terminal.answer", stalePrompt), { status: "done", value: { applied: false } });
  assert.deepEqual(await run("terminal.answer", stalePrompt), { status: "done", value: { applied: false } });
  const otherEffortApproval = { ...selected, requestId: "unrelated-approval", approvalId: 43, decision: "accept" };
  const changed: string[] = [];
  const answers: unknown[][] = [];
  let listener: (thread: string) => void = () => {};
  let subscribed: string | undefined;
  const harnessServer: NonNullable<Harness["server"]> = {
    readiness: async () => "ready",
    send: async () => false,
    onChange: f => { listener = f; },
    live: async (_home, thread) => {
      subscribed = thread;
      listener(thread);
      return { approvals: [{ id: 43, kind: "command", command: "git status", cwd: dir, reason: null, files: [], at: null }], text: null };
    },
    approve: async (_home, thread, id, decision) => {
      if (thread !== subscribed) return false;
      answers.push([thread, id, decision]);
      return true;
    },
  };
  const live = createTerminalLive(block => changed.push(block), () => harnessServer);
  assert.deepEqual(await approveTerminal(otherEffortApproval, live.approve), { status: "done", value: { applied: false } });
  const approval = { ...scope, block: "block:second", requestId: "confirmed-approval", approvalId: 43, decision: "accept" };
  assert.deepEqual(await approveTerminal({ ...approval, requestId: "before-subscribe" }, live.approve),
    { status: "done", value: { applied: false } });
  assert.equal((await live.live(approval.block)).approvals[0]?.id, 43);
  assert.deepEqual(changed, [approval.block]);
  assert.deepEqual(await approveTerminal(approval, live.approve), { status: "done", value: { applied: true } });
  assert.deepEqual(await approveTerminal(approval, live.approve), { status: "done", value: { applied: true } });
  assert.deepEqual(answers, [["fixture-session", 43, "accept"]]);

  const lockPlacement = await acquireLock(loadConfig(scope.effort).state + ".burst.lock", true);
  assert.ok(lockPlacement);
  try {
    const abort = new AbortController();
    const before = readFileSync(log, "utf8");
    const requestId = "cancelled-placement";
    const placement = run("terminal.place", { ...scope, requestId }, abort.signal);
    const receipt = operationJournal("terminal.place", "terminal-place-receipts");
    for (let i = 0; !receipt.read(requestId); i++) {
      assert.ok(i < 100, "placement reached the lock");
      await delay(10);
    }
    abort.abort();
    const result = await Promise.race([placement, delay(2000, "placement did not stop", { ref: false })]);
    assert.equal((result as { status?: string }).status, "uncertain");
    assert.equal(readFileSync(log, "utf8"), before);
  } finally {
    lockPlacement();
  }

  assert.deepEqual(await run("terminal.resolve", { ...scope, target: "second" }), { block: "block:second", name: "second" });
  const beforeHold = { ...scope, items: ["fixture-resource"], forBlock: "block:agent" };
  const blockedHold = { ...scope, items: beforeHold.items, forBlock: "block:second" };
  assert.deepEqual(await checkout("checkout.tryHold", beforeHold),
    { status: "held", hold: { block: "agent", items: ["fixture-resource"] } });
  assert.deepEqual(await checkout("checkout.tryHold", blockedHold),
    { status: "busy", taken: ["fixture-resource (held by agent)"] });
  await checkout("checkout.release", beforeHold);
  assert.deepEqual(await checkout("checkout.tryHold", blockedHold),
    { status: "held", hold: { block: "second", items: ["fixture-resource"] } });

  const first = { ...selected, requestId: "port-one" };
  const second = { ...scope, block: "block:second", requestId: "port-two" };
  const ports = await Promise.all([run("port.lease", first), run("port.lease", second)]) as Array<{ status: string; value: { port: number } }>;
  assert.ok(ports.every(result => result.status === "done"));
  assert.notEqual(ports[0]!.value.port, ports[1]!.value.port);
  assert.deepEqual(await run("port.lease", first), ports[0]);
  const service = { ...scope, requestId: "service-request", name: "service", words: ["printf", "test"], cwd: dir, callerBlock: "block:agent" };
  const serviceStarted = await run("service.start", service);
  assert.ok("value" in serviceStarted);
  assert.equal("cmd" in serviceStarted.value, false);
  assert.deepEqual(await run("service.start", service), serviceStarted);

  const byName = { ...scope, target: "agent", requestId: "reopen-by-name" };
  assert.deepEqual(await run("terminal.reopen", byName), {
    status: "done", value: { effort: "Fixture", block: "block:agent", session: "Fixture", agent: "block:previous-agent", reopened: false },
  });
  const namedLookup = readFileSync(log, "utf8");
  assert.deepEqual(await run("terminal.reopen", byName), {
    status: "done", value: { effort: "Fixture", block: "block:agent", session: "Fixture", agent: "block:previous-agent", reopened: false },
  });
  assert.equal(readFileSync(log, "utf8"), namedLookup);

  const reopen = { ...selected, requestId: "interrupted-reopen" };
  const journal = operationJournal("terminal.reopen", "terminal-reopen-receipts");
  const release = await journal.lock(reopen.requestId);
  assert.ok(release);
  try {
    journal.save(journal.create(reopen.requestId, reopen.effort, operationFingerprint(reopen), { status: "pending" }));
  } finally {
    release();
  }
  const beforeLookup = readFileSync(log, "utf8");
  assert.equal((await run("terminal.reopen", reopen) as { status: string }).status, "uncertain");
  assert.equal(readFileSync(log, "utf8"), beforeLookup);
  const calls = beforeLookup.trim().split("\n").map(row => JSON.parse(row) as string[]);
  assert.equal(calls.filter(args => args[0] === "send-key").length, 1);
  assert.equal(calls.filter(args => args[0] === "window" && args[1] === "new" && args[2] === "service").length, 1);
  assert.ok(calls.some(args => args.includes("session.move_block")));
});
