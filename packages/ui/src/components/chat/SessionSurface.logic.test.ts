import assert from "node:assert/strict";
import { test } from "node:test";
import { ago, contextView, formatDuration, formatTokens, limitView, splitSubagents } from "./SessionSurface.logic.ts";

test("formatTokens: k under a million, M above", () => {
  assert.deepEqual([940, 9_440, 94_400, 999_400, 6_605_474, 12_400_000].map(formatTokens), ["940", "9.4k", "94k", "999k", "6.6M", "12M"]);
});

test("formatDuration and ago", () => {
  assert.equal(formatDuration(3 * 864e5 + 2 * 36e5 + 5e4), "3d 2h");
  assert.equal(formatDuration(36e5 + 12 * 6e4), "1h 12m");
  assert.equal(formatDuration(-5), "0m");
  const now = Date.parse("2026-12-08T12:00:00Z");
  assert.equal(ago("2026-12-08T11:59:30Z", now), "just now");
  assert.equal(ago("2026-12-08T11:55:00Z", now), "5m ago");
  assert.equal(ago(null, now), null);
});

test("contextView: a percent only when the window is known", () => {
  assert.deepEqual(contextView({ used: 31_000, window: null, at: null }), { used: null, tone: null, value: "31k" });
  assert.deepEqual(contextView({ used: 210_000, window: 258_400, at: null }), { used: 81, tone: "warning", value: "210k / 258k" });
  assert.equal(contextView({ used: 250_000, window: 258_400, at: null }).tone, "error");
});

test("limitView: room left until its reset passes, then unknown rather than stale", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const live = limitView({ label: "Weekly", usedPercent: 84, resetsAt: "2026-12-10T14:30:00Z" }, now);
  assert.equal(live.left, 16);
  assert.equal(live.tone, "warning");
  assert.equal(live.value, "16% left");
  assert.match(live.detail!, /^Resets in 2d 2h · /);
  const past = limitView({ label: "Weekly", usedPercent: 99, resetsAt: "2026-12-08T11:00:00Z" }, now);
  assert.deepEqual([past.left, past.tone, past.value], [null, null, "reset"]);
  assert.match(past.detail!, /Reset 1h 0m ago/);
  assert.equal(limitView({ label: "5-hour", usedPercent: 0, resetsAt: null }, now).detail, null);
});

test("splitSubagents: running apart from the rest", () => {
  const sub = (id: string, state: "running" | "completed" | "interrupted" | "unknown") =>
    ({ id, name: id, type: null, model: null, state, background: null, startedAt: null, updatedAt: null });
  const { running, rest } = splitSubagents([sub("a", "running"), sub("b", "completed"), sub("c", "interrupted")]);
  assert.deepEqual(running.map((s) => s.id), ["a"]);
  assert.deepEqual(rest.map((s) => s.id), ["b", "c"]);
});
