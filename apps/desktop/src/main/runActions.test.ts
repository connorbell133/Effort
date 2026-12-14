import assert from "node:assert/strict";
import { test } from "node:test";
import { EngineError } from "@effort/client-ts";
import { createRunAction } from "./runActions.ts";

test("Run passes the selected effort, block and complete command to the owner", async () => {
  const calls: unknown[] = [];
  const run = createRunAction(params => async () => {
    calls.push(params);
    assert.match(params.requestId, /^[a-f0-9-]{36}$/);
    assert.deepEqual(params, {
      effort: "Board", block: "block:source", command: "printf first\nprintf second", requestId: params.requestId, requireCwd: true,
    });
    return { status: "done", value: { block: "block:created", session: "session:fixture" } };
  });
  assert.equal(await run("Board", "block:source", "/client-passed-cwd", "printf first\nprintf second"), "block:created");
  assert.equal(calls.length, 1);
});

test("Run reports an unresolved outcome without repeating the command", async () => {
  for (const outcome of ["in_progress", "uncertain", "disconnected_after_dispatch", "timeout_after_dispatch"] as const) {
    let calls = 0;
    const run = createRunAction(() => async () => {
      calls++;
      if (outcome === "in_progress" || outcome === "uncertain")
        return { status: outcome, message: "Check the Board for this window." };
      throw new EngineError(outcome, "Engine reply missing.");
    });
    await assert.rejects(run("Board", "block:source", "/client-cwd", "printf fixture"), /Check the Board/);
    assert.equal(calls, 1);
  }
});

test("Run keeps an unresolved request across owner restart and allows a fresh run after success", async () => {
  const journal = new Map<string, string>();
  const calls: Array<{ requestId: string; requireCwd?: boolean }> = [];
  let generation = 1;
  const run = createRunAction(params => async () => {
    calls.push(params);
    let block = journal.get(params.requestId);
    if (!block) {
      block = "block:created-" + (journal.size + 1);
      journal.set(params.requestId, block);
    }
    if (generation === 1) throw new EngineError("disconnected_after_dispatch", "The owner stopped after creation.");
    return { status: "done", value: { block, session: "session:fixture" } };
  });
  const click = (cwd: string) => run("Release @ QA", "block:source", cwd, "printf fixture");
  const first = click("/previous-cwd");
  const concurrent = click("/previous-cwd");
  assert.equal(first, concurrent);
  await assert.rejects(first, /Check the Board/);
  assert.equal(calls.length, 1);
  assert.equal(journal.size, 1);

  generation++;
  assert.equal(await click(""), "block:created-1");
  assert.equal(calls[1]!.requestId, calls[0]!.requestId);
  assert.equal(calls[1]!.requireCwd, true);
  assert.equal(journal.size, 1);

  assert.equal(await click(""), "block:created-2");
  assert.notEqual(calls[2]!.requestId, calls[1]!.requestId);
  assert.equal(calls[2]!.requireCwd, false);
  assert.equal(journal.size, 2);
});

test("Run forgets a peer refusal only if that attempt has no uncertain dispatch", async () => {
  const ids: string[] = [];
  const run = createRunAction(params => async () => {
    ids.push(params.requestId);
    if (ids.length === 2) throw new EngineError("disconnected_after_dispatch", "The peer may have opened the window.");
    if (ids.length < 4)
      throw Object.assign(Error("Peer unavailable."), { code: "peer_run_unavailable_before_dispatch" });
    return { status: "done", value: { session: "session:fixture", block: "block:created" } };
  });
  const click = () => run("Board@studio", "block:source@studio", "/fixture", "printf fixture");
  await assert.rejects(click(), /Peer unavailable/);
  await assert.rejects(click(), /Check the Board/);
  await assert.rejects(click(), /Peer unavailable/);
  assert.equal(await click(), "block:created");
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(ids.slice(1), [ids[1], ids[1], ids[1]]);
});
