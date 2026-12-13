import assert from "node:assert/strict";
import test from "node:test";
import { burstDisplayEvidence, queuedBurstEvidence } from "./burstConfirmationEvidence.ts";

const effort = "Fixture@studio";
const requestId = "one-request";
const evidence = (result: object) => burstDisplayEvidence({ effort, requestId, ...result }, effort, requestId);

test("only an exact successful phase with a valid result identity arms display confirmation", () => {
  for (const invalid of [
    { phase: "completed", block: "block:abc" },
    { phase: "started" },
    { phase: "started", block: "" },
    { phase: "started", block: "unqualified claim" },
    { phase: "starting", queueId: " " },
    { phase: "queued", queueId: [] },
    { phase: "queued", queueId: "queue", effort: "Other" },
    { phase: "queued", queueId: "queue", requestId: "another-request" },
  ]) assert.equal(evidence(invalid), null);
  assert.deepEqual(evidence({ phase: "started", block: "block:abc@studio" }),
    { phase: "started", target: { kind: "block", id: "block:abc@studio" } });
  assert.deepEqual(evidence({ phase: "starting", queueId: "queue" }),
    { phase: "queued", target: { kind: "queue", id: "queue" } });
});

test("exact lookups distinguish removed queues from confirmed promotion", () => {
  const lookup = (result: object) => queuedBurstEvidence({ operation: "burst.create", result: { effort, requestId, ...result } }, effort, requestId);
  assert.deepEqual(lookup({ phase: "uncertain" }), { phase: "uncertain" });
  assert.deepEqual(lookup({ phase: "started", block: "block:next@studio" }),
    { phase: "started", target: { kind: "block", id: "block:next@studio" } });
  assert.equal(lookup({ phase: "uncertain", requestId: "other" }), null);
  assert.equal(queuedBurstEvidence({ operation: "other", result: { effort, requestId, phase: "uncertain" } }, effort, requestId), null);
});
