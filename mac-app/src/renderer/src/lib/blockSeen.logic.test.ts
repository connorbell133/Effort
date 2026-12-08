import assert from "node:assert/strict";
import { test } from "node:test";

import { sentPending, unread } from "./blockSeen.logic.ts";

test("a send shows Working until Rex reports something newer, at most a minute", () => {
  const sent = Date.parse("2026-12-08T01:00:00Z");
  assert.ok(sentPending("2026-12-08T00:59:00Z", sent, sent + 1000));
  assert.ok(!sentPending("2026-12-08T01:00:02Z", sent, sent + 3000)); // Rex caught up
  assert.ok(!sentPending("2026-12-08T00:59:00Z", sent, sent + 61_000)); // expired
  assert.ok(!sentPending("2026-12-08T00:59:00Z", undefined, sent));
});

test("done is unread until visited after it finished", () => {
  const done = "2026-12-08T01:00:00Z";
  assert.ok(unread(done, undefined));
  assert.ok(unread(done, Date.parse("2026-12-08T00:00:00Z")));
  assert.ok(!unread(done, Date.parse("2026-12-08T01:00:01Z")));
});
