import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { BurstConfirmationMetric } from "../shared/burstConfirmationMetrics.ts";
import { readDesktopBurstConfirmationMetrics, recordDesktopBurstConfirmation } from "./burstConfirmationMetrics.ts";

function pendingMetric(id = "incident-721e8c24-767a-4a22-90b0-6e317217b13e"): BurstConfirmationMetric {
  const now = Date.now() - 10_000;
  return { id, submittedAt: now, observedAt: now, source: "desktop", build: "0.1.3",
    phase: null, status: "pending", elapsedMs: null, recoveredAt: null };
}

test("desktop timing storage preserves late recovery, rejecting raw identifiers and stale rewrites", (t) => {
  const state = mkdtempSync(join(tmpdir(), "effort-timing-"));
  t.after(() => rmSync(state, { force: true, recursive: true }));
  const pending = pendingMetric();
  const now = pending.submittedAt;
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

test("desktop timing reads accept only bounded files in their own private directory", (t) => {
  const state = mkdtempSync(join(tmpdir(), "effort-timing-private-"));
  t.after(() => rmSync(state, { force: true, recursive: true }));
  const row = pendingMetric();
  recordDesktopBurstConfirmation(state, row);
  const metrics = join(state, "burst-confirmation-metrics");
  const path = (id: string) => join(metrics, id + ".json");

  const symlinked = pendingMetric("incident-aaaaaaaa-767a-4a22-90b0-6e317217b13e");
  const outside = join(state, "outside.json");
  writeFileSync(outside, JSON.stringify(symlinked), { mode: 0o600 });
  symlinkSync(outside, path(symlinked.id));
  execFileSync("mkfifo", [path("incident-bbbbbbbb-767a-4a22-90b0-6e317217b13e")]);
  const publicRow = pendingMetric("incident-cccccccc-767a-4a22-90b0-6e317217b13e");
  writeFileSync(path(publicRow.id), JSON.stringify(publicRow));
  chmodSync(path(publicRow.id), 0o644);
  const oversized = pendingMetric("incident-dddddddd-767a-4a22-90b0-6e317217b13e");
  writeFileSync(path(oversized.id), JSON.stringify(oversized) + " ".repeat(2048), { mode: 0o600 });
  assert.deepEqual(readDesktopBurstConfirmationMetrics(state), [row]);

  const redirectedState = join(state, "redirect");
  mkdirSync(redirectedState);
  symlinkSync(metrics, join(redirectedState, "burst-confirmation-metrics"));
  const untrusted = pendingMetric("incident-eeeeeeee-767a-4a22-90b0-6e317217b13e");
  recordDesktopBurstConfirmation(redirectedState, untrusted);
  assert.deepEqual(readDesktopBurstConfirmationMetrics(redirectedState), []);
  assert.deepEqual(readDesktopBurstConfirmationMetrics(state), [row]);
  chmodSync(metrics, 0o755);
  assert.deepEqual(readDesktopBurstConfirmationMetrics(state), []);
});
