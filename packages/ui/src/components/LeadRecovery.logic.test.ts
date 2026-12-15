import assert from "node:assert/strict";
import { test } from "node:test";
import { settingsShowsLeadRecovery } from "./LeadRecovery.logic.ts";

test("a Team Lead page failure stays on that page, not in Settings", () => {
  const scoped = { scope: "project-key" };
  for (const page of ["/settings/setup", "/settings/appearance", "/settings/voice", "/settings"])
    assert.equal(settingsShowsLeadRecovery(scoped, page), false, page);
});

test("a failure from the open dialog shows on Setup only", () => {
  assert.equal(settingsShowsLeadRecovery({}, "/settings/setup"), true);
  assert.equal(settingsShowsLeadRecovery({}, "/settings/setup/"), true);
  for (const page of ["/settings/appearance", "/settings/voice", "/settings/agents", "/settings"])
    assert.equal(settingsShowsLeadRecovery({}, page), false, page);
});

test("no failure, no bar", () => {
  assert.equal(settingsShowsLeadRecovery(null, "/settings/setup"), false);
});
