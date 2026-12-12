import assert from "node:assert/strict";
import { test } from "node:test";
import { activeEffort, EFFORT_STATE_LABEL, effortState, goneReason } from "./effortState.logic.ts";

test("an effort whose session is gone has one state, is not active, and says why", () => {
  const study = { session: "Effort project onboarding study", live: false, archived: null,
    problems: ["no Rex session named 'Effort project onboarding study': rex-effort new, or fix the session in x.json"] };
  assert.equal(effortState(study), "gone");
  assert.equal(EFFORT_STATE_LABEL[effortState(study)], "Session gone");
  assert.equal(activeEffort(study), false);
  assert.match(goneReason(study), /^Session gone: no Rex session named 'Effort project onboarding study'/);
  assert.equal(goneReason({ ...study, problems: [] }), "Session gone: no Rex session named 'Effort project onboarding study' is running.");
  assert.equal(effortState({ live: false, archived: "2026-12-10T10:00:00Z" }), "archived");
  assert.equal(effortState({ live: true, archived: null }), "live");
  assert.equal(activeEffort({ live: true, archived: null }), true);
});
