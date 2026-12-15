import assert from "node:assert/strict";
import { test } from "node:test";
import type { Client } from "@effort/client-ts";
import { runReview } from "./review.ts";
import type { Output } from "./shell/run.ts";

test("accept uses the original caller and the owner-selected recorded work", async () => {
  const selection = { block: "block:agent", expectedAvailability: "recorded", expectedRound: 3,
    expectedCheckout: "/project", expectedDone: "round-3" };
  const calls: unknown[] = [];
  const outputs: Output[] = [];
  const request = async (op: string, params: unknown) => {
    calls.push([op, params]);
    if (op === "verdict.select") return selection;
    return "accepted work: reviewed";
  };
  await runReview({ write: output => outputs.push(output) }, {
    op: "verdict.select", kind: "accept", target: "work", text: "reviewed",
  }, { requestEngine: request as Client["requestEngine"] }, "Fixture", async () => {}, new AbortController().signal,
  { REX_BLOCK: "block:original", REX_EFFORT_BY: "alias" });
  assert.deepEqual(calls, [
    ["verdict.select", { effort: "Fixture", kind: "accept", target: "work", text: "reviewed" }],
    ["verdict.accept", { effort: "Fixture", callerBlock: "block:original", by: "block:original", ...selection, text: "reviewed" }],
  ]);
  assert.deepEqual(outputs, [{ kind: "text", text: "accepted work: reviewed" }]);
});

test("defer checks the observed predecessor once and refuses to replay a dropped reply", async () => {
  const selection = { block: "block:agent", expectedRound: 1, expectedCheckout: null,
    expectedPredecessor: "first", expectedPredecessorQueueId: "first-request" };
  const calls: string[] = [];
  const request = async (op: string, params: { expectedPredecessorQueueId?: string }) => {
    calls.push(op);
    if (op === "queue.defer.select") return selection;
    assert.equal(params.expectedPredecessorQueueId, "first-request");
    throw Object.assign(Error("dropped"), { code: "disconnected_after_dispatch" });
  };
  await assert.rejects(runReview({ write: assert.fail }, { op: "queue.defer.select", target: "work", after: "first", preserve: true },
    { requestEngine: request as Client["requestEngine"] }, "Fixture", async () => {}, new AbortController().signal, {}),
  /did not confirm/);
  assert.deepEqual(calls, ["queue.defer.select", "queue.defer"]);
});
