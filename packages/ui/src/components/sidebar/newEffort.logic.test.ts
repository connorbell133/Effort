import assert from "node:assert/strict";
import { test } from "node:test";
import type { Block, EffortHome, EffortSummary } from "../../shared/effort.ts";
import { newEffortProblem, recentCheckouts } from "./newEffort.logic.ts";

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
  for (const bad of ["a/b", " x", "-x", ".x"]) assert.match(newEffortProblem(bad, efforts)!, /Letters/);
  for (const taken of ["Mac app", "Mac-app", "Scratch"]) assert.match(newEffortProblem(taken, efforts)!, /taken/);
});

test("a name an archived effort holds says so and what frees it", () => {
  const efforts = [{ name: "qa-throwaway", session: "qa-throwaway", archived: "2026-12-15T12:00:00Z" }] as EffortSummary[];
  const problem = newEffortProblem("qa-throwaway", efforts)!;
  assert.match(problem, /archived effort qa-throwaway/);
  assert.match(problem, /~\/\.rex-effort\/efforts\/qa-throwaway\.json/);
});
