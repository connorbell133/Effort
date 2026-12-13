import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { BurstConfirmationMetric } from "../shared/burstConfirmationMetrics.ts";
import { readDesktopBurstConfirmationMetrics, recordDesktopBurstConfirmation } from "./burstConfirmationMetrics.ts";

test("desktop timing storage preserves late recovery, rejecting raw identifiers and stale rewrites", (t) => {
  const state = mkdtempSync(join(tmpdir(), "effort-timing-"));
  t.after(() => rmSync(state, { force: true, recursive: true }));
  const now = Date.now() - 10_000;
  const pending: BurstConfirmationMetric = {
    id: "incident-721e8c24-767a-4a22-90b0-6e317217b13e",
    submittedAt: now, observedAt: now, source: "desktop", build: "0.1.3",
    phase: null, status: "pending", elapsedMs: null, recoveredAt: null,
  };
  recordDesktopBurstConfirmation(state, { ...pending, requestId: "operation-123" });
  recordDesktopBurstConfirmation(state, { ...pending, source: "browser" });
  recordDesktopBurstConfirmation(state, { ...pending, id: "operation-123" });
  recordDesktopBurstConfirmation(state, { ...pending, build: "0.1.3-unsafe-text" });
  assert.deepEqual(readDesktopBurstConfirmationMetrics(state), []);
  recordDesktopBurstConfirmation(state, pending);
  assert.deepEqual(readDesktopBurstConfirmationMetrics(state), [pending]);
  const unconfirmed = { ...pending, status: "unconfirmed", phase: "queued", observedAt: now + 5000 } as const;
  recordDesktopBurstConfirmation(state, unconfirmed);
  const recovered = { ...unconfirmed, status: "confirmed", elapsedMs: 6000, observedAt: now + 6000, recoveredAt: now + 6000 };
  recordDesktopBurstConfirmation(state, recovered);
  recordDesktopBurstConfirmation(state, { ...pending, observedAt: now + 7000 });
  assert.deepEqual(readDesktopBurstConfirmationMetrics(state), [recovered]);
  const metrics = join(state, "burst-confirmation-metrics");
  assert.deepEqual(readdirSync(metrics), [pending.id + ".json"]);
  assert.equal(statSync(join(metrics, pending.id + ".json")).mode & 0o777, 0o600);
});
