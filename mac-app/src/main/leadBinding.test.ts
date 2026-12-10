import assert from "node:assert/strict";
import { test } from "node:test";
import { recordedLead } from "./leadBinding.ts";
import { sameBinding } from "../shared/projectOpen.ts";

test("a native recipient requires the same owner, live lead, recorded block and active session", () => {
  const state = { project_lead: { block: "b" }, transcripts: { b: { session_id: "t", kind: "codex", transcript_path: "/log" } } };
  const get = (s: Parameters<typeof recordedLead>[4], owner = "p") => recordedLead("e", "b", "p", { project_lead: owner }, s);
  const target = get(state)!.binding;
  assert.deepEqual(target, { project: "p", effort: "e", block: "b", session: "t", kind: "codex" });
  for (const [key, value] of Object.entries(target)) assert.equal(sameBinding(target, { ...target, [key]: value + "2" }), false);
  assert.equal(get(state, "another"), null);
  for (const change of [{ closed: true }, { archived: { b: {} } }, { project_lead: { block: "other" } },
    { project_lead: { block: "b", starting: true } }, { transcripts: {} }]) assert.equal(get({ ...state, ...change }), null);
});
