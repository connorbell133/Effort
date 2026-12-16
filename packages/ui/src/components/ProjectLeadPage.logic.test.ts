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

/** What the HTTP bridge (httpBridge.ts) throws for a 503 from a host whose engine is away (EFT-278). */
const away = (code: string, message: string) => Object.assign(new Error(message), { code });

test("a Team Lead that can't open because the engine is stopped or lacks Rex says so, not 'check the Rex connection' (EFT-278)", () => {
  const stopped = "The Effort engine on this host is not running. Open the Effort app on this host, or run `rex-effort serve --install` to keep it running, then retry.";
  assert.deepEqual(leadPageFailure(away("engine_stopped", stopped)), { code: "unknown", message: stopped });
  assert.deepEqual(leadPageFailure(away("rex_unavailable", "can't reach Rex")), { code: "unknown", message: "can't reach Rex" });
  // An engine still starting is waited for, as a starting lead is.
  const starting = leadPageFailure(away("engine_starting", "starting"));
  assert.equal(starting.code, "lead_starting");
  assert.equal(nextLeadStartCheck(starting, null, 0), leadStartPolling.interval);
  // Anything else keeps its own reading: a code the page doesn't know, or none.
  assert.match(leadPageFailure(away("not_found", "gone")).message, /Check the Rex connection/);
  assert.match(leadPageFailure(new Error("Engine unavailable")).message, /Check the Rex connection/);
});
