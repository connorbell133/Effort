import assert from "node:assert/strict";
import { test } from "node:test";
import type { EffortSummary } from "../shared/effort.ts";
import { markSent, unmarkSent, markUnread, markVisited, visitedAt, sentAt, seenVersion, subscribeSeen, notificationArchived, notificationRead, setNotificationArchived, setNotificationRead } from "./blockSeen.store.ts";
import { inboxNotifications, unreadReports, notificationKey } from "./blockSeen.logic.ts";
import { effortAttentionSummary } from "./notifications.logic.ts";

test("read and archive persist independently, revive new events and never resolve asks or merges", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-08T01:00:01Z"));
  const stored = new Map<string, string>();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const home = { host: "local", name: "effort" };
  const at = "2026-12-08T01:00:00Z";
  const report = { id: "done:retired", kind: "done", block: "retired", title: "DONE retired", text: "Finished review", at } as const;
  const ask = { ...report, id: "ask:a", kind: "ask" as const, generation: "question-1", at: undefined };
  const merge = { ...report, id: "pr:1", kind: "merge" as const, block: null, generation: "head-1", at: undefined };
  const legacy = { ...report, id: "done:legacy", at: undefined };
  const unknown = { ...report, id: "done:unknown", block: null, at: undefined };
  const inbox = [report, ask, merge, legacy, unknown];
  const effort = { inbox } as EffortSummary;
  const original = structuredClone(inbox);
  const summary = () => effortAttentionSummary(effort, visitedAt);
  const groups = () => inboxNotifications(inbox, (item) => notificationArchived(home, item));
  assert.deepEqual(groups(), { active: inbox, archived: [] });
  assert.deepEqual(summary(), { actionable: 2, unread: 3 });
  setNotificationRead(home, report, true);
  assert.equal(notificationRead(home, report), true);
  assert.deepEqual(groups(), { active: inbox, archived: [] }); // Reading never migrates into archive.
  assert.deepEqual(summary(), { actionable: 2, unread: 1 }); // Per-block legacy completion is read too.
  setNotificationArchived(home, report, true);
  assert.deepEqual(groups(), { active: inbox.slice(1), archived: [report] });
  assert.equal(notificationRead(home, report), true);
  setNotificationRead(home, report, false);
  assert.equal(notificationRead(home, report), false);
  assert.equal(notificationArchived(home, report), true);
  assert.deepEqual(summary(), { actionable: 2, unread: 3 }); // Archiving does not clear sidebar unread.
  setNotificationArchived(home, report, false);
  assert.equal(notificationRead(home, report), false);
  assert.deepEqual(groups(), { active: inbox, archived: [] });

  for (const item of [ask, merge]) {
    setNotificationRead(home, item, true);
    assert.equal(notificationRead(home, item), true);
    assert.equal(notificationArchived(home, item), false);
    setNotificationArchived(home, item, true);
    setNotificationRead(home, item, false);
    assert.equal(notificationRead(home, item), false);
    assert.equal(notificationArchived(home, item), true);
    assert.deepEqual(summary(), { actionable: 2, unread: 3 });
    setNotificationRead(home, item, true);
    const fresh = { ...item, generation: item.generation + ":new" };
    assert.equal(notificationRead(home, fresh), false);
    assert.equal(notificationArchived(home, fresh), false);
    assert.equal(notificationArchived({ ...home, name: "other" }, item), false);
    assert.equal(notificationArchived({ ...home, host: "remote" }, item), false);
    assert.equal(notificationArchived(home, { ...item, text: "Another question or PR title" }), false);
  }
  setNotificationArchived(home, report, true);
  markVisited({ id: report.block }); // Viewing a report uses this same visit contract.
  assert.equal(notificationArchived(home, report), true);
  const freshReport = { ...report, at: "2026-12-08T02:00:00Z" };
  assert.equal(notificationArchived(home, freshReport), false);
  assert.equal(notificationRead(home, freshReport), false);

  for (const item of [legacy, unknown, { ...report, at: "invalid" }]) {
    assert.equal(notificationKey(home, item), null);
    setNotificationArchived(home, item, true);
    assert.equal(notificationArchived(home, item), false);
  }
  const nullBlock = { ...report, block: null };
  setNotificationArchived(home, nullBlock, true); // Known event identity does not require a live block.
  assert.equal(notificationArchived(home, nullBlock), true);
  setNotificationArchived(home, nullBlock, false);

  // @ts-expect-error Node uses the query to create a second module instance with the same exports.
  const reloaded: typeof import("./blockSeen.store.ts") = await import("./blockSeen.store.ts?independent-reload");
  for (const item of [report, ask, merge]) {
    assert.equal(reloaded.notificationRead(home, item), true);
    assert.equal(reloaded.notificationArchived(home, item), true);
    reloaded.setNotificationArchived(home, item, false);
    assert.equal(notificationRead(home, item), true);
    assert.equal(notificationArchived(home, item), false);
  }
  reloaded.setNotificationRead(home, report, false);
  assert.deepEqual(summary(), { actionable: 2, unread: 3 });
  assert.deepEqual(inbox, original);
  assert.deepEqual(unreadReports(inbox, visitedAt), [report, legacy, unknown]);

  const screen = { ...report, generation: "screen-1" };
  setNotificationArchived(home, screen, true);
  markVisited({ id: screen.block, generation: screen.generation });
  const refreshed = { ...screen, at: "2026-12-08T01:01:00Z" };
  assert.equal(reloaded.notificationRead(home, refreshed), true);
  assert.equal(reloaded.notificationArchived(home, refreshed), true);
  assert.deepEqual(unreadReports([refreshed], reloaded.visitedAt), []);
  const newScreen = { ...refreshed, generation: "screen-2" };
  assert.deepEqual(unreadReports([newScreen], reloaded.visitedAt), [newScreen]);
  assert.equal(reloaded.notificationArchived(home, newScreen), false);
  reloaded.setNotificationRead(home, refreshed, false);
  assert.equal(notificationRead(home, refreshed), false);
  assert.equal(notificationArchived(home, refreshed), true);
});

test("store subscribers see sends, visits and unread changes, and stop after unsubscribe", (t) => {
  t.mock.method(Date, "now", () => 30_000);
  t.mock.timers.enable({ apis: ["setInterval"] });
  let calls = 0;
  const unsubscribe = subscribeSeen(() => calls++);
  t.after(unsubscribe);
  t.after(() => unmarkSent("subscription-test"));
  const initial = seenVersion();
  markSent("subscription-test");
  assert.equal(sentAt("subscription-test"), 30_000);
  assert.equal(seenVersion(), initial + 1);
  unmarkSent("subscription-test");
  assert.equal(sentAt("subscription-test"), undefined);
  // Missing storage is safe in Node and private mode; subscribers still update.
  markVisited({ id: "subscription-test" });
  markUnread("subscription-test");
  assert.equal(calls, 4);
  t.mock.timers.tick(15_000);
  assert.equal(calls, 5);
  t.mock.method(Date, "now", () => 45_000);
  assert.equal(seenVersion(), initial + 4 + 1e6);
  unsubscribe();
  unmarkSent("subscription-test");
  t.mock.timers.tick(15_000);
  assert.equal(calls, 5);
});
