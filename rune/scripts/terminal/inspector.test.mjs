import assert from "node:assert/strict";
import test from "node:test";
import { inspectorAction } from "./inspector.mjs";

const control = { key: "terminal-worker:local:session:s:block:b" };
const stale = () => Promise.reject(Error("action: stale tree revision 7"));

function harness(act, verb = "click", rect = [10, 20, 80, 30]) {
  const calls = { reads: 0, acts: 0, nudges: 0, clicks: [] };
  const run = inspectorAction({
    verb,
    read: async () => { calls.reads++; return { revision: calls.reads, control, rect }; },
    act: (revision, key) => { calls.acts++; assert.equal(key, control.key); return act(revision); },
    nudge: async () => { calls.nudges++; },
    click: async (key, x, y) => { calls.clicks.push([key, x, y]); return "clicked"; },
  });
  return { calls, run };
}

test("a current revision acts semantically and never clicks", async () => {
  const { calls, run } = harness(async revision => `acted ${revision}`);
  assert.equal(await run, "acted 1");
  assert.deepEqual([calls.acts, calls.nudges, calls.clicks.length], [1, 0, 0]);
});

test("a revision that keeps moving falls back to the same control's centre", async () => {
  const { calls, run } = harness(stale);
  assert.equal(await run, "clicked");
  assert.deepEqual([calls.acts, calls.nudges], [6, 6]);
  assert.deepEqual(calls.clicks, [[control.key, 50, 35]]);
});

test("other failures and non-click actions are not converted into clicks", async () => {
  await assert.rejects(harness(() => Promise.reject(Error("unknown key"))).run, /unknown key/);
  const focus = harness(stale, "focus");
  await assert.rejects(focus.run, /stayed stale/);
  assert.equal(focus.calls.clicks.length, 0);
  await assert.rejects(harness(stale, "click", null).run, /stayed stale/);
});
