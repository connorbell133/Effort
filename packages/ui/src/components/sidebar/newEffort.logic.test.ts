import assert from "node:assert/strict";
import { test } from "node:test";
import type { Block, EffortHome, EffortSummary } from "../../shared/effort.ts";
import { dirFailure, newEffortProblem, recentCheckouts, startBlocker } from "./newEffort.logic.ts";

const block = (id: string, role: Block["role"], cwd: string, since: string | null = null) => ({ id, role, cwd, since }) as Block;
const home = (orchestrator: string | null, blocks: Block[]) => ({ orchestrator, blocks }) as EffortHome;

test("recent checkouts: orchestrators first, newest first, no burst worktrees, no repeats", () => {
  const homes = [
    home("o1", [block("o1", "orchestrator", "/r/a", "2026-12-07T10:00"), block("x", "agent", "/wt/a-x", "2026-12-07T12:00"), block("s", "shell", "/r/c/", "2026-12-07T13:00")]),
    home("o2", [block("o2", "orchestrator", "/r/b", "2026-12-07T11:00"), block("v", "service", "/r/a", "2026-12-07T09:00")]),
    home(null, [block("z", "agent", "", null)]),
  ];
  assert.deepEqual(recentCheckouts(homes), ["/r/b", "/r/a", "/r/c"]);
  assert.deepEqual(recentCheckouts(homes, 1), ["/r/b"]);
});

test("a new effort's name: plain, and not an effort or session already", () => {
  const efforts = [{ name: "Mac-app", session: "Mac app" }, { name: "Scratch", session: "Scratch" }] as EffortSummary[];
  assert.equal(newEffortProblem("", efforts), null);
  assert.equal(newEffortProblem("Payments v2", efforts), null);
  // The message states the rule the engine enforces: ".", ".." and "-" are refused for their first character.
  for (const bad of ["a/b", " x", "-x", ".x", ".", "..", "-", "a".repeat(65)]) assert.match(newEffortProblem(bad, efforts)!, /^Starts with a letter or digit/);
  for (const taken of ["Mac app", "Mac-app", "Scratch"]) assert.match(newEffortProblem(taken, efforts)!, /taken/);
});

test("a name an archived effort holds says so and what frees it", () => {
  const efforts = [{ name: "qa-throwaway", session: "qa-throwaway", archived: "2026-12-15T12:00:00Z" }] as EffortSummary[];
  const problem = newEffortProblem("qa-throwaway", efforts)!;
  assert.match(problem, /archived effort qa-throwaway/);
  assert.match(problem, /~\/\.rex-effort\/efforts\/qa-throwaway\.json/);
});

test("a missing folder stays under the field; other failures are not folder errors", () => {
  assert.match(dirFailure(new Error("/nope is not a directory"))!, /No folder at this path/);
  assert.match(dirFailure("ProjectLeadError: Choose an existing project directory.")!, /No folder/);
  assert.equal(dirFailure(new Error("a Rex session named x exists")), null);
  // A missing program is not a missing folder: its message stays a toast and Start stays on.
  assert.equal(dirFailure(new Error("spawnSync rex ENOENT")), null);
});

test("Start effort says what is missing, in the order the form is filled", () => {
  const f = { name: "x", dir: "/r", fieldProblem: false, canStart: true, needsModel: false, picked: false };
  assert.equal(startBlocker(f), null);
  assert.match(startBlocker({ ...f, name: "" })!, /Name the effort/);
  assert.match(startBlocker({ ...f, dir: "" })!, /working directory/);
  assert.match(startBlocker({ ...f, name: "", dir: "" })!, /Name the effort/);
  assert.match(startBlocker({ ...f, fieldProblem: true })!, /Fix the field/);
  assert.match(startBlocker({ ...f, needsModel: true })!, /model/);
  assert.equal(startBlocker({ ...f, needsModel: true, picked: true }), null);
  assert.match(startBlocker({ ...f, canStart: false })!, /not available/);
});
