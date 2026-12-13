import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatMessage, TranscriptSlice } from "../../../../../engine/node/src/shared/effort";
import { applySlice, type PendingSend, tailOf, unrecorded } from "./chat.logic.ts";

const m = (id: string, role: ChatMessage["role"] = "assistant", text = id): ChatMessage => ({ id, role, text, at: null });
const slice = (o: Partial<TranscriptSlice>): TranscriptSlice => ({ log: "1", rev: 1, total: 0, start: 0, messages: [], changed: [], ...o });

test("a delta appends, a changed message is replaced, and every other message keeps its object", () => {
  const [a, b, c] = [m("a"), m("b"), m("c")];
  const held = applySlice(null, slice({ total: 3, start: 0, messages: [a, b, c] }));
  const b2 = { ...b, text: "b with its result" };
  const d = m("d");
  const next = applySlice(held, slice({ rev: 2, total: 4, start: 3, messages: [d], changed: [[1, b2]] }));
  assert.deepEqual(next.messages.map((x) => x.text), ["a", "b with its result", "c", "d"]);
  assert.equal(next.messages[0], a);
  assert.equal(next.messages[2], c);
  assert.deepEqual([next.rev, next.total], [2, 4]);
  assert.equal(applySlice(next, slice({ rev: 3, total: 4, start: 4 })).messages, next.messages, "nothing new: the same array");
});

test("an earlier page goes before what is held; a slice of another read replaces it all", () => {
  const tail = applySlice(null, slice({ total: 5, start: 3, messages: [m("d"), m("e")] }));
  const more = applySlice(tail, slice({ rev: 9, total: 5, start: 1, messages: [m("b"), m("c")] }), true);
  assert.deepEqual([more.start, more.rev, more.messages.map((x) => x.id)], [1, 1, ["b", "c", "d", "e"]]);
  assert.equal(applySlice(tail, slice({ start: 0, messages: [m("x")] }), true), tail, "a page that does not join is dropped");
  const fresh = applySlice(more, slice({ log: "2", total: 1, start: 0, messages: [m("n")] }));
  assert.deepEqual([fresh.log, fresh.messages.map((x) => x.id)], ["2", ["n"]]);
  assert.deepEqual(tailOf(more, 2), { ...more, start: 3, messages: more.messages.slice(-2) });
});

test("restoring a window keeps existing row objects except for changed messages", () => {
  const a = m("a"), b = m("b");
  const held = applySlice(null, slice({ total: 5, start: 3, messages: [a, b] }));
  const continuity = { history: "same-source", offset: 24, digest: "digest" };
  const next = applySlice(held, slice({
    log: "reparsed", rev: 2, total: 6, start: 2, restored: true, continuity,
    messages: [m("earlier"), { ...a }, { ...b, text: "changed" }, m("later")],
  }), true);
  assert.equal(next.start, 2);
  assert.equal(next.messages[1], a);
  assert.equal(next.messages[2]?.text, "changed");
  assert.equal(next.continuity, continuity);
});

test("a send shows until the transcript records it, matched in order after the line count it was sent at", () => {
  const p = (key: string, text: string, after: number, state: PendingSend["state"] = "sent"): PendingSend => ({ key, text, after, at: 0, state });
  const pending = [p("1", "go on", 2), p("2", "go on", 2), p("3", "and then  stop", 2)];
  const chat = (msgs: ChatMessage[]) => ({ start: 0, messages: msgs });
  const before = [m("u0", "user", "go on"), m("a0")];
  assert.deepEqual(unrecorded(pending, chat(before)).map((x) => x.key), ["1", "2", "3"], "an older equal line is not it");
  const one = [...before, m("u1", "user", "go on")];
  assert.deepEqual(unrecorded(pending, chat(one)).map((x) => x.key), ["2", "3"]);
  const all = [...one, m("a1"), m("u2", "user", "go on"), m("u3", "user", "and then stop")];
  assert.deepEqual(unrecorded(pending, chat(all)), []);
  assert.deepEqual(unrecorded([p("4", "go on", 2, "failed")], chat(all)).map((x) => x.key), ["4"], "a failed send stays");
  const long = "Read the attached file and reply with its secret word, nothing else at all.";
  assert.deepEqual(unrecorded([p("5", `${long}\n\n/up/a.txt`, 0)], chat([m("u", "user", `${long}\n\n[file a.txt]`)])), [], "attachments: same start");
});
