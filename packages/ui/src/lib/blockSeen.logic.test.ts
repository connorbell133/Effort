import assert from "node:assert/strict";
import { test } from "node:test";

import { doneReport, inboxNotifications, filterNotifications, type NotificationFilters, sentPending, unread, unreadCompletion, unreadReports } from "./blockSeen.logic.ts";

test("a send shows Sent until Rex reports something newer, at most a minute", () => {
  const sent = Date.parse("2026-12-08T01:00:00Z");
  assert.ok(sentPending("2026-12-08T00:59:00Z", sent, sent + 1000, "idle"));
  assert.ok(!sentPending("2026-12-08T01:00:02Z", sent, sent + 3000, "idle")); // Rex caught up
  assert.ok(!sentPending("2026-12-08T00:59:00Z", sent, sent + 61_000, "idle")); // expired
  assert.ok(!sentPending("2026-12-08T00:59:00Z", undefined, sent, "idle"));
  assert.ok(!sentPending("2026-12-08T00:59:00Z", sent, sent + 1000, "working"));
  assert.ok(!sentPending("2026-12-08T00:59:00Z", sent, sent + 1000, "needs-you"));
});

test("done is unread until visited after it finished", () => {
  const done = "2026-12-08T01:00:00Z";
  assert.ok(unread(done, undefined));
  assert.ok(unread(done, Date.parse("2026-12-08T00:00:00Z")));
  assert.ok(!unread(done, Date.parse("2026-12-08T01:00:01Z")));
});

test("a DONE report on an idle block stays read until a later completion", () => {
  const idle = { state: "idle", since: "2026-01-01T02:00:00Z" };
  const report = { kind: "done", id: "done:a", block: "a", title: "DONE a", text: "Report", at: "2026-01-01T01:00:00Z" } as const;
  const read = Date.parse(report.at);
  assert.equal(unreadCompletion(idle, undefined, undefined), false);
  assert.equal(unreadCompletion(idle, report, undefined), true);
  assert.equal(unreadCompletion(idle, report, read), false);
  assert.equal(unreadCompletion(idle, { ...report, at: idle.since }, read), true);
  assert.equal(unreadCompletion(idle, { ...report, at: undefined }, read), true);
});

test("an idle orchestrator's timestamped DONE report is unread until its chat is visited", () => {
  const block = { state: "idle", since: "2026-12-08T02:00:00Z" };
  const report = { kind: "done", id: "done:orch", block: "orch", title: "DONE", text: "Report", at: "2026-12-08T01:00:00Z" } as const;
  const selected = doneReport([report], "orch");
  assert.equal(unreadCompletion(block, selected, undefined), true);
  assert.equal(unreadCompletion(block, selected, Date.parse(report.at)), false);
});

test("unread reports include archived and text-only completions, independently of asks and merges", () => {
  const report = { kind: "done", id: "done:archived", block: "archived", title: "DONE archived", text: "Finished review", at: "2026-12-08T01:00:00Z" } as const;
  const inbox = [report, { ...report, id: "ask:a", kind: "ask" as const }, { ...report, id: "pr:1", kind: "merge" as const }, { ...report, id: "done:unknown", block: null }];
  const before = structuredClone(inbox);
  assert.deepEqual(unreadReports(inbox, () => undefined), [report, inbox[3]]);
  assert.deepEqual(unreadReports(inbox, () => Date.parse(report.at)), [inbox[3]]);
  assert.deepEqual(unreadReports(inbox, () => undefined), [report, inbox[3]]);
  assert.deepEqual(inbox, before);
});

test("reading alone never archives; grouping uses only explicit notification archive state", () => {
  const report = { kind: "done", id: "done:retired", block: "retired", title: "DONE retired", text: "Finished review", at: "2026-12-08T01:00:00Z" } as const;
  const legacy = { ...report, id: "done:legacy", at: undefined };
  const unknown = { ...legacy, id: "done:unknown", block: null };
  const inbox = [report, legacy, unknown];
  assert.deepEqual(inboxNotifications(inbox, () => false), { active: inbox, archived: [] });
  assert.deepEqual(inboxNotifications(inbox, (item) => item.id === report.id), { active: [legacy, unknown], archived: [report] });
});

test("read, archive and type filters compose across every combination and preserve source order", () => {
  const kinds = ["done", "ask", "merge", "done", "ask", "merge"] as const;
  const inbox = kinds.map((kind, i) => ({ id: String(i), kind, block: "b", title: "Notification", text: "Text" }));
  const readGroups = { all: ["0", "1", "2", "3", "4", "5"], unread: ["0", "3", "5"], read: ["1", "2", "4"] };
  const archiveGroups = { active: ["0", "1", "5"], archived: ["2", "3", "4"], all: readGroups.all };
  const kindGroups = { all: readGroups.all, done: ["0", "3"], ask: ["1", "4"], merge: ["2", "5"] };
  for (const read of ["all", "unread", "read"] as const) {
    for (const archive of ["active", "archived", "all"] as const) {
      for (const kind of ["all", "done", "ask", "merge"] as const) {
        const filters: NotificationFilters = { read, archive, kind };
        const expected = readGroups[read].filter((id) => archiveGroups[archive].includes(id) && kindGroups[kind].includes(id));
        assert.deepEqual(filterNotifications(inbox, filters,
          (item) => readGroups.read.includes(item.id), (item) => archiveGroups.archived.includes(item.id)).map((item) => item.id), expected,
          JSON.stringify(filters));
      }
    }
  }
  assert.deepEqual(filterNotifications([], { read: "all", archive: "active", kind: "all" }, () => false, () => false), []);
});
