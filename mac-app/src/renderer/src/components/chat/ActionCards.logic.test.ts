import assert from "node:assert/strict";
import { test } from "node:test";
import type { EffortAction, EffortSummary } from "../../../../../../engine/node/src/shared/effort";
import { board } from "../../../../../../engine/node/src/shared/fixtures.ts";
import { placeActions } from "../../../../../../engine/node/src/shared/effortActions.logic.ts";
import { actionPaths, actionTitle, cardBlock, recipientBlock, conversationDestination, sendDirection, reportPath, sweepItems } from "./ActionCards.logic.ts";

const home = board("Demo");

test("a card's block is the board's live one, with its newest PR; another effort's or a closed one is not live", () => {
  const live = home.blocks.find((b) => b.prs.length)!;
  const c = cardBlock(home, "Demo", live.id, "renamed since");
  assert.equal(c.live, live);
  assert.equal(c.pr!.n, Math.max(...live.prs.map((p) => p.n)));
  assert.deepEqual(cardBlock(home, "Demo", "block:gone", "gone"), { id: "block:gone", name: "gone", effort: "Demo", live: null, pr: null });
  assert.equal(cardBlock(home, "Other", live.id, live.name).live, null);
  assert.equal(cardBlock(home, "Demo", null, live.name).id, live.id); // a notice names the block only
  assert.equal(cardBlock(null, "Demo", null, "x").id, null);
});

test("titles say what happened", () => {
  const e = { effort: "e", at: "2026-12-07T00:00:00Z", by: null };
  assert.equal(actionTitle({ ...e, action: "burst", block: "b", name: "n" }), "Burst started");
  assert.equal(actionTitle({ ...e, action: "retire", block: "b", name: "n" }), "Retired");
  assert.equal(actionTitle({ ...e, action: "key", block: "b", name: "n", keys: ["y"] }), "Keys pressed");
  assert.equal(actionTitle({ ...e, action: "sweep", retired: [], removed: [], kept: [], forgotten: [] }), "Swept");
  assert.equal(actionTitle({ ...e, action: "note", cleared: 2 }), "Note 2 removed");
  assert.equal(actionTitle({ ...e, action: "archive", session: "S", closed: [] }), "Effort archived");
});

test("a sweep is one list, kept ones with their reason", () => {
  const a: Extract<EffortAction, { action: "sweep" }> = {
    effort: "e", at: "2026-12-07T00:00:00Z", by: null, action: "sweep", retired: [{ block: "b:1", name: "r" }], removed: [{ path: "/wt/b", branch: "b", pr: 3 }],
    kept: [{ path: "/wt/c", reason: "it has uncommitted changes" }], forgotten: [{ block: "b:2", name: "f" }],
  };
  assert.deepEqual(sweepItems(a).map((i) => [i.kind, i.label, i.detail, i.block]), [
    ["retired", "r", null, "b:1"], ["removed", "/wt/b", "b · #3 merged", null],
    ["kept", "/wt/c", "it has uncommitted changes", null], ["forgotten", "f", null, "b:2"],
  ]);
});

test("a DONE's report is a path only when it is one", () => {
  const done = (text: string) => ({ action: "done" as const, effort: "e", at: "2026-12-08T00:00:00Z", by: "b:1", block: "b:1", name: "a", text });
  assert.equal(reportPath(done("~/r/a.md")), "~/r/a.md");
  assert.equal(reportPath(done("merged, nothing to report")), null);
  assert.equal(reportPath({ ...done("/r/a.md"), action: "ask" }), null);
});

test("the sample orchestrator's log places on its tool calls, chained calls in order, and the app's note at its time", () => {
  const block = home.orchestrator!, at = home.at;
  const base = { effort: home.name, at, by: block };
  const brief = "/demo/brief.md";
  const actions: EffortAction[] = [
    { ...base, action: "burst", block: "block:2", name: "sample", profile: "ui", harness: "claude", branch: "sample", dir: "/demo", brief, report: "/demo/report.md", task: "Review greeting" },
    { ...base, action: "send", block: "block:2", name: "sample", text: "Review greeting" },
    { ...base, by: "app", action: "note", text: "Sample note" },
  ];
  const chat = placeActions([{id: "cmd", role: "tool", text: "", at, tool: {name: "Bash", input: "rex-effort burst", done: at}}], actions, block, true, true);
  assert.deepEqual(chat.filter(m => m.tool?.actions).map(m => m.tool!.actions!.map(a => a.action)), [["burst", "send"], ["note"]]);
  assert.ok(actionPaths(chat).includes(brief));
});

test("a signal's title in its own block's chat says what the block did, not that it needs the reader", () => {
  const s = { effort: "e", at: "2026-12-08T10:00:00Z", by: "block:1", block: "block:1", name: "n", text: "q" };
  assert.equal(actionTitle({ ...s, action: "ask" }), "Needs you");
  assert.equal(actionTitle({ ...s, action: "ask" }, true), "Asked the orchestrator");
  assert.equal(actionTitle({ ...s, action: "done" }, true), "Reported done");
});

test("recipient routing uses the recorded effort, board host and block identity across a harness switch", () => {
  const renamed = { ...home.blocks[0]!, name: "Coordinator", predecessor: "block:old" };
  const target = { ...home, host: "lab", blocks: [renamed] };
  const summary = { name: target.name, host: target.host, isProjectLead: true } as EffortSummary;
  const action = { action: "send" as const, at: home.at, by: null, effort: home.name, block: "block:old", name: "Orchestrator", text: "Done" };
  const block = recipientBlock(target.blocks, action.block);
  assert.equal(block, renamed);
  const current = { ...target, name: "child" };
  const source = { host: current.host, effort: current.name, block: "block:child" };
  const send = { ...action, source };
  const outgoing = sendDirection(send, current, source.block);
  assert.equal(outgoing.received, false);
  assert.deepEqual(conversationDestination(outgoing.endpoint!, target, summary, block), {
    label: "Team Lead", session: target.session, route: { host: "lab", effort: target.name, block: renamed.id } });
  assert.deepEqual(sendDirection(send, target, renamed.id), { received: true, endpoint: source, self: false });
  assert.equal(sendDirection(action, target, renamed.id).endpoint, null);
  assert.equal(sendDirection({ ...action, by: renamed.id }, target, renamed.id).self, true);
  assert.equal(conversationDestination(outgoing.endpoint!, home, summary, block).route, null);
  assert.equal(conversationDestination(outgoing.endpoint!, target, { ...summary, isProjectLead: false }, block).label, "Orchestrator");
  assert.equal(conversationDestination(outgoing.endpoint!, target, summary, { ...renamed, role: "agent" }).label, "Coordinator");
  assert.equal(recipientBlock(target.blocks, action.name), undefined);
  // A block reopened twice: a route or action naming its first block finds the block it runs in now.
  const reopened = { id: "block:c", predecessor: "block:b", previous: ["block:a", "block:b"] };
  assert.equal(recipientBlock([{ id: "block:x" }, reopened], "block:a"), reopened);
});
