import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyRunWarning, recentRunCount, usageNotice } from "./ci-usage.mjs";

const input = {
  api: "https://api.github.com",
  repository: "example/effort",
  token: "fixture",
  now: Date.parse("2026-12-18T12:00:00Z"),
};

test("uses one bounded request for the preceding 24 hours", async () => {
  let calls = 0;
  const count = await recentRunCount({
    ...input,
    request: async (url, options) => {
      calls++;
      assert.equal(url.pathname, "/repos/example/effort/actions/runs");
      assert.equal(url.searchParams.get("created"), ">=2026-12-17T12:00:00.000Z");
      assert.equal(url.searchParams.get("per_page"), "1");
      assert.equal(options.headers.Authorization, "Bearer fixture");
      assert.ok(options.signal instanceof AbortSignal);
      return { ok: true, json: async () => ({ total_count: 240 }) };
    },
  });
  assert.equal(count, 240);
  assert.equal(calls, 1);
});

test("warns at the review threshold and rejects invalid API responses", async () => {
  assert.doesNotMatch(usageNotice(dailyRunWarning - 1), /^::warning::/);
  assert.match(usageNotice(dailyRunWarning), /^::warning::/);
  await assert.rejects(recentRunCount({
    ...input, request: async () => ({ ok: false, status: 403 }),
  }), /HTTP 403/);
  for (const count of [null, -1, "240"]) {
    await assert.rejects(recentRunCount({
      ...input, request: async () => ({ ok: true, json: async () => ({ total_count: count }) }),
    }), /Run count unavailable/);
  }
});
