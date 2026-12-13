import assert from "node:assert/strict";
import { test } from "node:test";

import type { EffortSummary, InboxItem } from "../../../../../engine/node/src/shared/effort.ts";
import { countedTitle, attentionCount, staleLabel, attentionStatus, effortAttentionSummary, projectAttentionSummary, inboxNotes, needsYouTotal, NOTHING_SEEN, type OnScreen } from "./notifications.logic.ts";

const ask = (block: string, text = "Which port?"): InboxItem => ({ id: `ask:${block}`, kind: "ask", block, title: `ASK ${block}`, text });
const done = (block: string): InboxItem => ({ id: `done:${block}`, kind: "done", block, title: `DONE ${block}`, text: "report.md" });
const merge = (n: number, block: string | null = "b1"): InboxItem => ({ id: `pr:${n}`, kind: "merge", block, title: `MERGE · repo#${n}`, text: `PR ${n}` });
const effort = (name: string, inbox: InboxItem[] | null): EffortSummary => ({
  name, session: `${name} session`, effort: true, host: "local", live: true, problems: [], needs_you: inbox?.length ?? 0,
  live_bursts: 0, merge_ready: 0, last_activity: null, orchestrator: null, archived: null, inbox,
});
const ALL = { ask: true, done: true, merge: true };

/** Runs portfolios through in order; the titles each one notifies. */
function run(portfolios: EffortSummary[][], kinds = ALL, onScreen: OnScreen = null) {
  let seen = NOTHING_SEEN;
  return portfolios.map((p) => {
    const out = inboxNotes(seen, p, { kinds, onScreen });
    seen = out.seen;
    return out.show.map((n) => n.title);
  });
}

test("items there at start never notify; a new one does, once", () => {
  assert.deepEqual(
    run([[effort("e", [ask("a")])], [effort("e", [ask("a"), done("b")])], [effort("e", [ask("a"), done("b")])]]),
    [[], ["DONE b · e session"], []],
  );
});

test("an effort's first known inbox is its start: a seeded (null) portfolio, then the first fresh one, notifies nothing", () => {
  assert.deepEqual(run([[effort("e", null)], [effort("e", [ask("a")])], [effort("e", [ask("a"), ask("c")])]]), [[], [], ["ASK c · e session"]]);
  // An effort that appears later (a new burst session) starts the same way.
  assert.deepEqual(run([[effort("e", [])], [effort("e", []), effort("f", [ask("x")])]]), [[], []]);
});

test("a block asking again with another question notifies again; a failed collect and back does not", () => {
  assert.deepEqual(
    run([[effort("e", [])], [effort("e", [ask("a", "one?")])], [effort("e", null)], [effort("e", [ask("a", "one?")])], [effort("e", [ask("a", "two?")])]]),
    [[], ["ASK a · e session"], [], [], ["ASK a · e session"]],
  );
  // Answered (gone from the inbox) and the same question again: once per item.
  assert.deepEqual(run([[effort("e", [])], [effort("e", [ask("a")])], [effort("e", [])], [effort("e", [ask("a")])]]), [[], ["ASK a · e session"], [], []]);
});

test("a kind turned off is seen without notifying, and stays quiet when turned back on", () => {
  let seen = inboxNotes(NOTHING_SEEN, [effort("e", [])], { kinds: ALL, onScreen: null }).seen;
  const off = inboxNotes(seen, [effort("e", [merge(1), ask("a")])], { kinds: { ...ALL, merge: false }, onScreen: null });
  assert.deepEqual(off.show.map((n) => n.kind), ["ask"]);
  seen = off.seen;
  assert.deepEqual(inboxNotes(seen, [effort("e", [merge(1), ask("a")])], { kinds: ALL, onScreen: null }).show, []);
});

test("nothing for what is on screen: the block's chat for ask and done, the effort's dashboard for merge", () => {
  const start = [effort("e", [])];
  const next = [effort("e", [ask("a"), done("b"), merge(7, "a")])];
  const titles = (onScreen: OnScreen) => run([start, next], ALL, onScreen)[1];
  assert.deepEqual(titles({ host: "local", effort: "e", block: "a" }), ["DONE b · e session", "MERGE · repo#7 · e session"]);
  assert.deepEqual(titles({ host: "local", effort: "e", block: null }), ["ASK a · e session", "DONE b · e session"]);
  assert.deepEqual(titles({ host: "local", effort: "other", block: "a" }).length, 3);
  assert.deepEqual(titles(null).length, 3);
});

test("a note says where clicking goes: the chat, or the dashboard for merge", () => {
  const { show } = inboxNotes({ items: new Set(), efforts: new Set(["local\ne"]) }, [effort("e", [ask("a"), merge(3)])], { kinds: ALL, onScreen: null });
  assert.deepEqual(show.map((n) => [n.kind, n.host, n.effort, n.block, n.body]), [["ask", "local", "e", "a", "Which port?"], ["merge", "local", "e", null, "PR 3"]]);
});

test("the count: needs you across efforts, in the tab title", () => {
  assert.equal(needsYouTotal([effort("a", [ask("x"), done("y")]), effort("b", [merge(1)]), effort("c", null)]), 2);
  assert.equal(needsYouTotal(null), 0);
  assert.equal(countedTitle("rex-effort", 3), "(3) rex-effort");
  assert.equal(countedTitle("rex-effort", 0), "rex-effort");
});

test("summary separates DONE plus ask and merge on one block; mark read clears only unread", () => {
  const at = "2026-12-08T01:00:00Z";
  const e = effort("e", [ask("a"), merge(1, "a"), merge(2, "a"), { ...done("a"), at }]);
  assert.deepEqual(effortAttentionSummary(e, () => undefined), { actionable: 3, unread: 1 });
  assert.deepEqual(effortAttentionSummary(e, () => Date.parse(at)), { actionable: 3, unread: 0 });
  assert.deepEqual(effortAttentionSummary(e, () => Date.parse(at) - 1), { actionable: 3, unread: 1 });
});

test("summary counts distinct completion events on a block against their own times", () => {
  const at = "2026-12-08T01:00:00Z";
  const e = effort("e", [{ ...done("a"), at }, { ...done("a"), id: "done:a:later", at: "2026-12-08T02:00:00Z" }]);
  assert.deepEqual(effortAttentionSummary(e, () => undefined), { actionable: 0, unread: 2 });
  assert.deepEqual(effortAttentionSummary(e, () => Date.parse(at)), { actionable: 0, unread: 1 });
});

test("missing inbox and legacy timestamps never fabricate completion counts", () => {
  for (const inbox of [null, undefined]) {
    const e = { ...effort("e", null), inbox, needs_you: 2, merge_ready: 1, live_bursts: 5 };
    assert.deepEqual(effortAttentionSummary(e, () => undefined), { actionable: 2, unread: 0 });
  }
  const e = { ...effort("e", []), needs_you: 9 };
  assert.deepEqual(effortAttentionSummary(e, () => undefined), { actionable: 0, unread: 0 });
  const legacy = effort("e", [done("a")]);
  assert.deepEqual(effortAttentionSummary(legacy, () => undefined), { actionable: 0, unread: 1 });
  assert.deepEqual(effortAttentionSummary(legacy, () => 1), { actionable: 0, unread: 0 });
  assert.deepEqual(effortAttentionSummary(effort("e", [{ ...done("a"), block: null }]), () => undefined), { actionable: 0, unread: 1 });
});

test("project summary includes lead and efforts, and becomes read without hiding asks", () => {
  const lead = effort("lead", [done("lead-block")]);
  const child = effort("child", [done("child-block"), ask("child-block")]);
  assert.deepEqual(projectAttentionSummary([lead, child], () => undefined), { actionable: 1, unread: 2 });
  assert.deepEqual(projectAttentionSummary([lead, child], (id) => id === "lead-block" ? 1 : undefined), { actionable: 1, unread: 1 });
  assert.deepEqual(projectAttentionSummary([lead, child], () => 1), { actionable: 1, unread: 0 });
  assert.deepEqual(projectAttentionSummary([], () => undefined), { actionable: 0, unread: 0 });
});

test("folder status uses actionable, problem and unread evidence; retained bursts are not Working", () => {
  const e = { ...effort("e", [done("a")]), live_bursts: 3 };
  assert.equal(attentionStatus(effortAttentionSummary(e, () => undefined)), "unread");
  assert.equal(attentionStatus(effortAttentionSummary(e, () => 1)), null);
  assert.equal(attentionStatus({ actionable: 0, unread: 1 }, true), "failed");
  assert.equal(attentionStatus({ actionable: 1, unread: 1 }, true), "attention");
  assert.equal(attentionStatus(effortAttentionSummary({ ...e, inbox: null, needs_you: 0 }, () => undefined)), null);
});

test("a stale merge item shows its age but is not counted", () => {
  const merge: InboxItem = { id: "pr:x", kind: "merge", block: null, title: "MERGE", text: "" };
  const stale: InboxItem = { ...merge, id: "pr:y", confirmed_at: new Date(Date.now() - 12 * 60_000).toISOString() };
  assert.equal(attentionCount({ inbox: [merge, stale], needs_you: 1 } as EffortSummary), 1);
  assert.equal(staleLabel(merge), null);
  assert.equal(staleLabel(stale), "Stale · last ready 12m ago");
  assert.equal(staleLabel({ ...merge, confirmed_at: null }), "Stale · last ready unknown");
});

test("a ready PR that comes back ready with a new head notifies again; the same head after a gap does not (EFT-42)", () => {
  const ready = (head: string) => ({ ...merge(5), head });
  // Ready at A, not ready while CI re-runs after a push, ready at B: two notifications.
  assert.deepEqual(run([[effort("e", [])], [effort("e", [ready("A")])], [effort("e", [])], [effort("e", [ready("B")])]]),
    [[], ["MERGE · repo#5 · e session"], [], ["MERGE · repo#5 · e session"]]);
  // Ready at A, missing (a failed collect or reconnect), ready at A again: one.
  assert.deepEqual(run([[effort("e", [])], [effort("e", [ready("A")])], [effort("e", null)], [effort("e", [ready("A")])]]),
    [[], ["MERGE · repo#5 · e session"], [], []]);
  // Asks keep their rule: the same question again does not notify, whatever else changes.
  assert.deepEqual(run([[effort("e", [])], [effort("e", [ask("a")])], [effort("e", [])], [effort("e", [{ ...ask("a"), head: "B" }])]]),
    [[], ["ASK a · e session"], [], []]);
});
