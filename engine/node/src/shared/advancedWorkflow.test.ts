import assert from "node:assert/strict";
import { test } from "node:test";
import { advancedWorkflowTimeout, CHECKOUT_BOOTSTRAP_TIMEOUT_MS, forkWorkerTimeout } from "./advancedWorkflow.ts";

test("hosted forks retain the complete configured checkpoint wait and checkout bootstrap", () => {
  const overTwoMinutes = 345;
  assert.equal(forkWorkerTimeout(undefined), 90_000 + CHECKOUT_BOOTSTRAP_TIMEOUT_MS + 120_000);
  assert.equal(forkWorkerTimeout(overTwoMinutes), overTwoMinutes * 1000 + CHECKOUT_BOOTSTRAP_TIMEOUT_MS + 120_000);
  for (const operation of ["checkout.action", "checkout.run"] as const) {
    const limit = advancedWorkflowTimeout(operation, "fork");
    assert.ok(limit.workerMs >= forkWorkerTimeout(86_400));
    assert.ok(limit.timeoutMs > limit.workerMs);
    assert.ok(limit.timeoutMs < 2_147_483_647);
  }
});

test("ordinary checkout and non-fork switch operations keep their original budgets", () => {
  assert.deepEqual(advancedWorkflowTimeout("checkout.run", "checkpoint"), { workerMs: 120_000, timeoutMs: 125_000 });
  assert.deepEqual(advancedWorkflowTimeout("checkout.action", "merge-back"), { workerMs: 120_000, timeoutMs: 125_000 });
  assert.deepEqual(advancedWorkflowTimeout("switch.check"), { workerMs: 25_000, timeoutMs: 30_000 });
  assert.deepEqual(advancedWorkflowTimeout("switch.harness"), { workerMs: 120_000, timeoutMs: 125_000 });
});
