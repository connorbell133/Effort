import assert from "node:assert/strict";
import { test } from "node:test";
import { prStatus } from "./PrStatusIcon.logic.ts";

const ready = { state: "open", ci: "pass", review: "approved", draft: false, merge_ready: true } as const;

test("only the merge-ready contract makes an open PR green", () => {
  assert.deepEqual(prStatus(ready), { kind: "ready", label: "Ready to merge", color: "text-success-foreground" });
  assert.deepEqual(prStatus({ ...ready, merge_ready: false }), {
    kind: "passed", label: "CI passed · Merge readiness unconfirmed",
  });
  assert.deepEqual(prStatus({ ...ready, draft: true }), { kind: "unknown", label: "Draft pull request" });
  assert.deepEqual(prStatus({ state: "open", ci: null, review: "review required" }), {
    kind: "unknown", label: "Merge readiness unknown",
  });
});

test("known CI and review blockers take priority over configurable readiness gates", () => {
  assert.deepEqual(prStatus({ ...ready, ci: "pending" }), {
    kind: "pending", label: "CI queued or running", color: "text-orange-700 dark:text-orange-400",
  });
  assert.deepEqual(prStatus({ ...ready, ci: "fail" }), {
    kind: "failed", label: "CI failed", color: "text-destructive-foreground",
  });
  for (const ci of ["pass", "pending"] as const) {
    assert.deepEqual(prStatus({ ...ready, ci, review: "changes requested" }), {
      kind: "failed", label: "Changes requested", color: "text-destructive-foreground",
    });
  }
  assert.equal(prStatus({ ...ready, ci: "fail", review: "changes requested" }).label, "Changes requested and CI failed");
});

test("terminal PR states take priority, including archived PRs with only a state", () => {
  const stale = { ...ready, ci: "fail", review: "changes requested" } as const;
  const merged = { kind: "merged", label: "Merged", color: "text-violet-700 dark:text-violet-400" };
  assert.deepEqual(prStatus({ ...stale, state: "merged" }), merged);
  assert.deepEqual(prStatus({ state: "merged" }), merged);
  assert.deepEqual(prStatus({ ...stale, state: "closed" }), { kind: "closed", label: "Closed without merging" });
});
