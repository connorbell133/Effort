import assert from "node:assert/strict";
import { test } from "node:test";
import { LEAD_UNREACHABLE_PROBLEM, leadProblems, type ThreadStatus } from "./leadHealth.ts";
import { leadUnreachable } from "../shared/leadUnreachable.ts";

const cfg = { name: "Effort-lead", project_lead: "project-key" };
const state = (extra = {}) => ({
  project_lead: { block: "block:lead" },
  transcripts: { "block:lead": { kind: "codex", session_id: "01a25d4c-0000-4000-8000-000000000000", transcript_path: "/x.jsonl" } },
  archived: {},
  ...extra,
});
const blocks = [{ id: "block:lead", role: "orchestrator", app: "codex" }];
const says = (status: string | null): ThreadStatus & { asked: string[] } => {
  const asked: string[] = [];
  return Object.assign(async (thread: string) => (asked.push(thread), status), { asked });
};

test("a Codex Team Lead whose conversation the daemon doesn't hold is one of the effort's problems, in the page's words", async () => {
  const status = says("notLoaded");
  assert.deepEqual(await leadProblems(cfg, state(), blocks, status), [LEAD_UNREACHABLE_PROBLEM]);
  assert.deepEqual(status.asked, ["01a25d4c-0000-4000-8000-000000000000"]);
  // A live lead with no Rex status record still names its foreground process.
  assert.deepEqual(await leadProblems(cfg, state(), [{ id: "block:lead", app: "", proc: "codex" }], says("notLoaded")), [LEAD_UNREACHABLE_PROBLEM]);
  assert.equal(LEAD_UNREACHABLE_PROBLEM,
    "Team Lead can’t be reached. The current Codex daemon doesn’t hold this conversation. Open the Team Lead to reconnect.");
  const page = leadUnreachable("x");
  assert.ok(LEAD_UNREACHABLE_PROBLEM.startsWith(page.title + ". "), "the dashboard leads with the page's status");
  assert.ok(page.summary.startsWith("The current Codex daemon doesn’t hold this conversation."));
});

test("a held conversation, a daemon that can't say, or a lead that isn't a live Codex lead is no problem", async () => {
  for (const s of ["idle", "active", null]) assert.deepEqual(await leadProblems(cfg, state(), blocks, says(s)), [], String(s));
  const lost = says("notLoaded");
  const none = async (c: object, st: object, bl: object[] | undefined) => assert.deepEqual(await leadProblems(c, st, bl, lost), []);
  await none({ name: "e" }, state(), blocks); // not a project's lead effort
  await none(cfg, state({ closed: true }), blocks);
  await none(cfg, state({ archived: { "block:lead": {} } }), blocks);
  await none(cfg, state({ project_lead: { block: "block:lead", starting: true } }), blocks);
  await none(cfg, state({ transcripts: { "block:lead": { kind: "claude", session_id: "s" } } }), blocks);
  await none(cfg, state(), [{ id: "block:lead", app: "zsh" }]); // Codex exited to the shell
  await none(cfg, state(), [{ id: "block:lead", app: "codex", proc: "zsh" }]); // a stale status: the foreground is a shell
  await none(cfg, state(), []); // the block is gone
  await none(cfg, state(), undefined); // the session is not live
  assert.deepEqual(lost.asked, [], "nothing asks the daemon when the lead is not a live Codex lead");
  assert.deepEqual(await leadProblems(cfg, state(), blocks, async () => { throw Error("socket"); }), []);
});
