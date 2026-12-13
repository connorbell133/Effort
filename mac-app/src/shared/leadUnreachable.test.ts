import assert from "node:assert/strict";
import { test } from "node:test";
import { leadUnreachable } from "./leadUnreachable.ts";

test("an unreachable Team Lead leads with a plain status, keeps the steps apart, and says why Send is off", () => {
  const notice = leadUnreachable("01a25d4c-0000-4000-8000-000000000000");
  assert.equal(notice.title, "Team Lead can’t be reached");
  assert.doesNotMatch(notice.title + notice.summary, /codex resume|Rex block/, "the status carries no operator steps");
  assert.ok(notice.steps.some((s) => s.includes("codex resume 01a25d4c-0000-4000-8000-000000000000")), "the steps keep the resume line");
  assert.match(notice.composer, /send once the Team Lead reconnects/);
  assert.match(notice.composer, /draft is kept/);
});
