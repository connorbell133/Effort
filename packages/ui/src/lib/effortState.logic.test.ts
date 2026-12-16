import assert from "node:assert/strict";
import { test } from "node:test";
import { activeEffort, blockPageHeader, EFFORT_STATE_LABEL, effortState, emptyEffortLine, goneReason, isEffort, plainSession, sessionKind, UNMANAGED_SESSION_NOTE } from "./effortState.logic.ts";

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

test("an archived effort's empty sidebar line says Archived, not Session gone", () => {
  assert.equal(emptyEffortLine({ live: false, archived: "2026-12-12T21:00:00Z" }, []), "Archived · no chats were recorded");
  assert.equal(emptyEffortLine({ live: false, archived: null }, []), "Session gone · no chats were recorded");
  assert.equal(emptyEffortLine({ live: false, archived: null }, null), "Session gone");
  assert.equal(emptyEffortLine({ live: true, archived: null }, []), "No blocks");
});

test("a block page in a plain Rex session names the session and says Effort doesn't manage it", () => {
  assert.deepEqual(blockPageHeader({ session: "Effort App", effort: false }), { title: "Effort App", note: UNMANAGED_SESSION_NOTE });
  assert.match(UNMANAGED_SESSION_NOTE, /doesn't manage/);
  assert.deepEqual(blockPageHeader({ session: "payments", effort: true }), { title: "payments", note: null });
  assert.deepEqual(blockPageHeader(undefined), { title: "No active effort", note: null });
});

test("one answer for whether a row is an effort: the engine's, unknown until the row is listed (EFT-318)", () => {
  assert.equal(sessionKind({ effort: true }), "effort");
  assert.equal(sessionKind({ effort: false }), "session");
  assert.equal(sessionKind(undefined), null);
  assert.equal(sessionKind(null), null);
  assert.deepEqual([isEffort({ effort: true }), plainSession({ effort: true })], [true, false]);
  assert.deepEqual([isEffort({ effort: false }), plainSession({ effort: false })], [false, true]);
  assert.deepEqual([isEffort(undefined), plainSession(undefined)], [false, false], "unknown is neither");
});
