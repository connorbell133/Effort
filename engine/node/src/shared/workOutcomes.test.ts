import assert from "node:assert/strict";
import { test } from "node:test";
import { CONVERSION_WINDOW_MS, workRoundOutcomes, type FinishContract, type LaunchEvidence, type RoundEvidence, type WorkPrEvidence } from "./workOutcomes.ts";

const start = "2026-01-01T00:00:00.000Z", firstDay = "2026-01-01T06:00:00.000Z", late = "2026-01-02T01:00:00.000Z";
const finish: FinishContract = { version: 1, intent: "pr", checks: ["pr", "proof"], custom: {} };
const launch = (id: string, rounds: RoundEvidence[]): LaunchEvidence => ({ id, launchedAt: start, finish, currentRound: 1, rounds });
const observed = (id: string, fields: Partial<WorkPrEvidence> = {}): WorkPrEvidence => ({
  id, head: "checked", state: "open", source: "exact_head", observedAt: firstDay, attributedAt: firstDay, ...fields,
});

test("receipts outrank ambiguous inferred matches and a new PR head invalidates the earlier check evidence", () => {
  const result = workRoundOutcomes([
    launch("confirmed", [{
      round: 1, ambiguous: true,
      verification: { status: "verified", head: "checked", prId: "confirmed-pr", at: firstDay },
      prs: [observed("inferred"), observed("confirmed-pr", { source: "receipt", action: "updated", state: "closed", head: "later", observedAt: late })],
    }]),
    launch("conflicting", [{ round: 1, prs: [observed("one"), observed("two")] }]),
  ], Date.parse(late));
  const [confirmed, ambiguous] = result.rounds;
  assert.equal(confirmed?.verification, "unknown");
  assert.deepEqual(confirmed?.pullRequests.map(pr => [pr.id, pr.association, pr.state]), [["confirmed-pr", "updated", "closed"]]);
  assert.equal(confirmed?.observationAgeMs, 0);
  assert.equal(ambiguous?.association, "ambiguous");
  assert.equal(result.distinctPrs, 1);
});

test("matured conversion requires a timely association or an exact lookup after the cutoff", () => {
  const now = Date.parse(start) + CONVERSION_WINDOW_MS + 3600_000;
  const result = workRoundOutcomes([
    launch("timely", [{ round: 1, prs: [observed("early")] }]),
    launch("negative", [{ round: 1, noPrAt: late }]),
    launch("poll-failed-before-cutoff", [{ round: 1, noPrAt: firstDay }]),
    launch("first-observed-late", [{ round: 1, prs: [observed("late", { observedAt: late, attributedAt: late })] }]),
  ], now);
  assert.deepEqual(result.launches24h.map(row => row.status), ["converted", "not_converted", "unknown", "unknown"]);
  assert.equal(result.conversion24h.knownMatured, 2);
  assert.equal(result.conversion24h.unknownMatured, 2);
  assert.equal(result.distinctPrs, 2);
});
