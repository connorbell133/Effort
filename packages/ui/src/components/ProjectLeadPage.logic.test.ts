import assert from "node:assert/strict";
import { test } from "node:test";
import { leadPageFailure, leadStartPolling, nextLeadStartCheck } from "./ProjectLeadPage.logic.ts";

const starting = { code: "lead_starting", message: "still starting" } as const;

test("a Team Lead that is still starting is checked again", () => {
  assert.equal(nextLeadStartCheck(starting, null, 1000), leadStartPolling.interval);
  assert.equal(nextLeadStartCheck(starting, 1000, 1000 + leadStartPolling.limit - 1), leadStartPolling.interval);
});

test("checks stop at the limit so the person sees the failure", () => {
  assert.equal(nextLeadStartCheck(starting, 1000, 1000 + leadStartPolling.limit), null);
});

test("other failures are not retried", () => {
  assert.equal(nextLeadStartCheck({ code: "harness_exited", message: "exited" }, null, 0), null);
  assert.equal(nextLeadStartCheck({ code: "unknown", message: "?" }, null, 0), null);
});

test("a bridge without a Team Lead operation names it instead of the generic failure", () => {
  const missing = Object.assign(new Error("This client can't use projectProvider: the host's bridge does not offer it."),
    { name: "UnsupportedBridgeMethod", method: "projectProvider" });
  const failure = leadPageFailure(missing);
  assert.equal(failure.code, "unknown");
  assert.match(failure.message, /does not offer projectProvider/);
  assert.match(leadPageFailure(new Error("socket closed")).message, /Effort could not open this Team Lead/);
  const starting = 'Effort project lead: {"code":"lead_starting","message":"Starting"}';
  assert.equal(leadPageFailure(new Error(starting)).code, "lead_starting");
});
