import "./fixtures/scratchHome.ts";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { lastTurnError, recordedFailure } from "./harnessFailure.ts";
import { boardQuestionKey, currentBoardItem, harnessFailures, role, triage } from "./model.ts";
import { starter } from "./burst.ts";
import type { Bag } from "./core.ts";

const codexEvent = (payload: object, timestamp = "2026-12-16T05:40:00Z") => JSON.stringify({ timestamp, type: "event_msg", payload });
const rejected = "The 'gpt-nope' model is not supported when using Codex with a ChatGPT account.";
const claudeError = JSON.stringify({
  type: "assistant",
  isApiErrorMessage: true,
  message: { model: "<synthetic>", content: [{ type: "text", text: "There's an issue with the selected model (nope)." }] },
});

test("a Codex turn that failed on its model is read from the rollout, and a later turn clears it (EFT-324)", () => {
  const failed = [codexEvent({ type: "task_started" }), codexEvent({ type: "error", message: rejected }), codexEvent({ type: "task_complete" })];
  assert.deepEqual(lastTurnError("codex", failed), { text: rejected, occurrence: "2026-12-16T05:40:00Z" });
  assert.equal(lastTurnError("codex", [codexEvent({ type: "task_started" }), codexEvent({ type: "task_complete", error: { message: rejected } })])?.text, rejected);
  // Codex retrying a stream is not a failed turn.
  assert.equal(lastTurnError("codex", [codexEvent({ type: "task_started" }), codexEvent({ type: "stream_error", message: "Reconnecting 1/5" })]), null);
  assert.equal(lastTurnError("codex", [...failed, codexEvent({ type: "task_started" }), codexEvent({ type: "agent_message", message: "OK" })]), null);
});

test("a Claude Code API error ends the transcript until the agent speaks again", () => {
  assert.equal(lastTurnError("claude", [claudeError])?.text, "There's an issue with the selected model (nope).");
  assert.equal(lastTurnError("claude", [claudeError, JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "OK" }] } })]), null);
});

test("a burst whose harness failed asks you, with the error, instead of idling as LEFT (EFT-323, EFT-324)", () => {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-failure-"));
  try {
    const rollout = join(dir, "rollout.jsonl");
    writeFileSync(rollout, [codexEvent({ type: "task_started" }), codexEvent({ type: "error", message: rejected })].join("\n") + "\n");
    const record = { kind: "codex", session_id: "t", transcript_path: rollout };
    const st = { transcripts: { "block:g": record, "block:w": record } };
    const blocks: Bag[] = [
      { id: "block:g", name: "gpt", role: "agent", state: "idle", spawn: { kind: "codex" } },
      // Rex's own "error" for a harness that reports one.
      { id: "block:c", name: "cl", role: "agent", state: "error", now: "There's an issue with the selected model", spawn: { kind: "claude" } },
      { id: "block:w", name: "busy", role: "agent", state: "working", spawn: { kind: "codex" } },
    ];
    harnessFailures(blocks, st, starter.texts);
    // On main these had no question: Codex's showed idle and LEFT, and the board nudged it.
    assert.match(blocks[0]!.question!, /gpt's harness stopped on an error: The 'gpt-nope' model is not supported/);
    assert.match(blocks[1]!.question!, /cl's harness stopped on an error: There's an issue with the selected model/);
    assert.equal(blocks[2]!.question, undefined, "a working block is not failed");
    // The rollout moves on: a new turn ran, and the question goes.
    appendFileSync(rollout, codexEvent({ type: "task_started" }) + "\n");
    assert.equal(recordedFailure("codex", rollout), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an OpenCode burst is an agent from Effort's own record, not a service (EFT-323)", () => {
  const b = { id: "block:o", name: "ocd", proc: "opencode", app: "", label: "Effort/ocd" };
  assert.equal(role({}, b, { spawned: { "block:o": { kind: "opencode" } } }), "agent");
  assert.equal(role({}, b), "service", "an unrecorded process is still a service");
});

test("an answer to a harness failure is checked against the same question the Board showed", () => {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-failure-"));
  try {
    const rollout = join(dir, "rollout.jsonl");
    writeFileSync(rollout, [codexEvent({ type: "task_started" }), codexEvent({ type: "error", message: rejected })].join("\n") + "\n");
    const cfg = { name: "e", state: join(dir, "state.json") };
    const st: Bag = {
      spawned: { "block:g": { name: "gpt", kind: "codex" } }, transcripts: { "block:g": { kind: "codex", transcript_path: rollout } },
      predecessors: {}, holds: {}, verdicts: {}, waited: {}, answered: {}, archived: {},
    };
    const block = () => ({ id: "block:g", name: "gpt", app: "codex", state: "idle", label: "x/gpt" });
    // On the first push this came back undefined: the Board showed the question, and its answer was refused as stale.
    const item = currentBoardItem(cfg, block(), { prs: [], work_round: 0 }, st, "ask", "recorded");
    assert.match(item?.question ?? "", /gpt's harness stopped on an error/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("answering one harness failure does not hide a later failure with the same error", () => {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-failure-"));
  try {
    const rollout = join(dir, "rollout.jsonl");
    writeFileSync(rollout, [codexEvent({ type: "task_started" }), codexEvent({ type: "error", message: rejected })].join("\n") + "\n");
    const st: Bag = { transcripts: { "block:g": { kind: "codex", transcript_path: rollout } }, answered: {} };
    const look = () => {
      const b: Bag = { id: "block:g", name: "gpt", role: "agent", state: "idle", spawn: { kind: "codex" } };
      harnessFailures([b], st, starter.texts);
      return triage({}, [b], st)[0];
    };
    const [first] = look();
    assert.ok(first, "the failure asks");
    st.answered["block:g"] = first.question_id; // what itemAction records when you dismiss it
    assert.deepEqual(look(), [], "the dismissed failure stays dismissed");
    // The person sent it again, and the retry failed the same way.
    appendFileSync(rollout, [codexEvent({ type: "task_started" }, "2026-12-16T06:00:00Z"), codexEvent({ type: "error", message: rejected }, "2026-12-16T06:00:01Z")].join("\n") + "\n");
    const [again] = look();
    assert.ok(again, "the new failure asks again");
    // A reply chosen on the first failure is stale for the second: same words, another occurrence.
    assert.notEqual(boardQuestionKey(again), boardQuestionKey(first));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unreadable record is no failure and does not stop the refresh", { skip: process.getuid?.() === 0 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-failure-"));
  const locked = join(dir, "locked");
  try {
    mkdirSync(locked);
    writeFileSync(join(locked, "rollout.jsonl"), codexEvent({ type: "error", message: rejected }) + "\n");
    chmodSync(locked, 0o000);
    assert.equal(recordedFailure("codex", join(locked, "rollout.jsonl")), null);
  } finally {
    chmodSync(locked, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});
