import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { ChatMessage } from "../shared/effort.ts";
import { assignSenders, readSent, recordSent, type SentLedger } from "./sentLedger.ts";

const senderOf = (m: ChatMessage, ledger: SentLedger, chain: ReadonlySet<string>) => assignSenders([m], ledger, chain).get(m);
import { chatSlice } from "./transcriptHistory.ts";

const temp = (t: { after(fn: () => void): void }) => {
  const dir = mkdtempSync(join(tmpdir(), "effort-sent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const user = (text: string, at: string | null = "2026-12-16T05:00:10.000Z"): ChatMessage => ({ id: text.slice(0, 8), role: "user", text, at });
const kickoff = "You are a backend agent.\n\nMigrations must be reversible.";

test("a recorded send names its sender; a person's message and other roles name none", t => {
  const dir = temp(t);
  recordSent(dir, "block:a", kickoff, { kind: "effort", purpose: "kickoff" }, new Date("2026-12-16T05:00:00Z"));
  const ledger = readSent(dir);
  const chain = new Set(["block:a"]);
  assert.deepEqual(senderOf(user(kickoff), ledger, chain), { kind: "effort", purpose: "kickoff" });
  // The harness may re-wrap whitespace when it records a pasted message.
  assert.deepEqual(senderOf(user("  You are a backend agent. Migrations must be reversible.\n"), ledger, chain), { kind: "effort", purpose: "kickoff" });
  assert.equal(senderOf(user("Please also add a test"), ledger, chain), undefined);
  assert.equal(senderOf({ ...user(kickoff), role: "assistant" }, ledger, chain), undefined);
  // The ledger keeps digests, never the text.
  assert.doesNotMatch(readFileSync(join(dir, "sent.jsonl"), "utf8"), /backend agent/);
});

test("a send matches only its block (or any block when sent before the block existed), at or after it was sent", t => {
  const dir = temp(t);
  recordSent(dir, "block:a", "You are not finished (report). Next: commit.", { kind: "effort", purpose: "nudge" }, new Date("2026-12-16T05:00:00Z"));
  recordSent(dir, null, kickoff, { kind: "effort", purpose: "kickoff" }, new Date("2026-12-16T05:00:00Z"));
  const ledger = readSent(dir);
  const nudge = user("You are not finished (report). Next: commit.");
  assert.equal(senderOf(nudge, ledger, new Set(["block:b"])), undefined, "another block's chat");
  assert.deepEqual(senderOf(nudge, ledger, new Set(["block:old", "block:a"])), { kind: "effort", purpose: "nudge" }, "a predecessor's");
  assert.equal(senderOf({ ...nudge, at: "2026-12-16T04:50:00.000Z" }, ledger, new Set(["block:a"])), undefined, "typed before the send");
  assert.deepEqual(senderOf(user(kickoff), ledger, new Set(["block:z"])), { kind: "effort", purpose: "kickoff" });
});

test("a long send matches a transcript line that ends differently (attachments appended)", t => {
  const dir = temp(t);
  const brief = "Read the brief and do the work. ".repeat(10);
  recordSent(dir, "block:a", brief, { kind: "block", effort: "core", block: "block:lead", name: "Orchestrator" }, new Date("2026-12-16T05:00:00Z"));
  const got = senderOf(user(brief + "\n/Users/connor/uploads/shot.png"), readSent(dir), new Set(["block:a"]));
  assert.deepEqual(got, { kind: "block", effort: "core", block: "block:lead", name: "Orchestrator" });
  assert.equal(senderOf(user("Read the brief and do the work."), readSent(dir), new Set(["block:a"])), undefined);
});

test("each send names one turn: the person typing the same words later is still the person", t => {
  const dir = temp(t);
  const from = { kind: "block", effort: "core", block: "block:lead", name: "Team Lead" } as const;
  recordSent(dir, "block:a", "continue", from, new Date("2026-12-16T05:00:00Z"));
  const turns = [user("continue", "2026-12-16T05:00:01.000Z"), user("continue", "2026-12-16T08:00:00.000Z")];
  const senders = assignSenders(turns, readSent(dir), new Set(["block:a"]));
  assert.deepEqual(senders.get(turns[0]!), from);
  assert.equal(senders.get(turns[1]!), undefined);
});

test("repeated nudges with the same text claim their turns in order", t => {
  const dir = temp(t);
  const nudge = "You are not finished (report). Next: commit.";
  for (const at of ["05:00:00", "05:10:00"]) recordSent(dir, "block:a", nudge, { kind: "effort", purpose: "nudge" }, new Date(`2026-12-16T${at}Z`));
  const turns = ["05:00:01", "05:05:00", "05:10:01"].map((at, i) => ({ ...user(nudge, `2026-12-16T${at}.000Z`), id: "t" + i }));
  const senders = assignSenders(turns, readSent(dir), new Set(["block:a"]));
  // The second turn came before the second nudge was sent: the person typed it.
  assert.deepEqual(turns.map((m) => senders.get(m)?.kind ?? null), ["effort", null, "effort"]);
});

test("the ledger survives a torn line and is read again when it changes", t => {
  const dir = temp(t);
  recordSent(dir, "block:a", "one", { kind: "effort", purpose: "notice" }, new Date("2026-12-16T05:00:00Z"));
  appendFileSync(join(dir, "sent.jsonl"), '{"at":"2026-12-16T05:00:01Z","blo');
  assert.equal(readSent(dir).byDigest.size, 1);
  recordSent(dir, "block:a", "two", { kind: "effort", purpose: "notice" }, new Date("2026-12-16T05:00:02Z"));
  const ledger = readSent(dir);
  assert.equal(ledger.byDigest.size, 2);
  assert.ok(senderOf(user("two"), ledger, new Set(["block:a"])));
});

test("the chat carries the sender of Effort's kickoff and nudges, and the person's own turns stay theirs", async t => {
  const root = temp(t);
  const effort = join(root, "state", "core");
  mkdirSync(effort, { recursive: true });
  const transcript = join(root, "chat.jsonl");
  const line = (uuid: string, text: string, timestamp: string) =>
    JSON.stringify({ type: "user", uuid, timestamp, message: { role: "user", content: text } }) + "\n";
  const nudge = "You are not finished (report). Next: commit, then run `rex-effort pr`.";
  recordSent(effort, null, kickoff, { kind: "effort", purpose: "kickoff" }, new Date("2026-12-16T05:00:00Z"));
  writeFileSync(transcript, line("u1", kickoff, "2026-12-16T05:00:03Z") + line("u2", "and add a test", "2026-12-16T05:01:00Z"));
  writeFileSync(join(effort, "state.json"), JSON.stringify({ transcripts: { "block:a": { kind: "claude", transcript_path: transcript, session_id: "s" } } }));
  const state = join(effort, "state.json");
  const first = await chatSlice(join(root, "state"), "block:a", {}, undefined, state);
  assert.deepEqual(first.messages.map(m => m.sender ?? null), [{ kind: "effort", purpose: "kickoff" }, null]);

  // A nudge is written to the ledger before it is typed, so the delta that brings its line already names Effort.
  recordSent(effort, "block:a", nudge, { kind: "effort", purpose: "nudge" }, new Date("2026-12-16T05:02:00Z"));
  appendFileSync(transcript, line("u3", nudge, "2026-12-16T05:02:01Z"));
  const delta = await chatSlice(join(root, "state"), "block:a", { log: first.log, rev: first.rev }, undefined, state);
  assert.deepEqual(delta.messages.map(m => m.sender), [{ kind: "effort", purpose: "nudge" }]);
});
