import assert from "node:assert/strict";
import { test } from "node:test";

import { sentFolded, sentLabel, sentPreview } from "./SentMessageRow.logic.ts";

test("the heading says who sent the turn and why, from its recorded sender", () => {
  assert.equal(sentLabel({ kind: "effort", purpose: "kickoff" }), "Kickoff from Effort");
  assert.equal(sentLabel({ kind: "effort", purpose: "nudge" }), "Nudge from Effort");
  assert.equal(sentLabel({ kind: "effort", purpose: "handoff" }), "Handoff from Effort");
  assert.equal(sentLabel({ kind: "block", effort: "core", block: "block:l", name: "Orchestrator" }, "Team Lead"), "Message from Team Lead");
  assert.equal(sentLabel({ kind: "block", effort: "core", block: "block:l", name: "api" }), "Message from api");
  assert.equal(sentLabel({ kind: "block", effort: "core", block: "block:l" }), "Message from another agent");
});

test("kickoffs and handoffs fold; a short nudge reads in full", () => {
  assert.equal(sentFolded({ kind: "effort", purpose: "kickoff" }, "short"), true);
  assert.equal(sentFolded({ kind: "effort", purpose: "handoff" }, "short"), true);
  assert.equal(sentFolded({ kind: "effort", purpose: "nudge" }, "You are not finished (report). Next: commit."), false);
  assert.equal(sentFolded({ kind: "effort", purpose: "notice" }, "a\nb\nc\nd\ne"), true);
});

test("a folded turn previews its first non-empty line", () => {
  assert.equal(sentPreview("\n\nYou are a backend agent.\nMigrations must be reversible."), "You are a backend agent.");
  assert.equal(sentPreview("x".repeat(200), 10), "xxxxxxxxx…");
});
