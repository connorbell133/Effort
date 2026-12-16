import assert from "node:assert/strict";
import { test } from "node:test";
import type { Block, EffortHome, EffortSummary } from "../../shared/effort.ts";
import { dirFailure, folderOptions, newEffortDir, newEffortProblem, newEffortProject, recentCheckouts, startBlocker } from "./newEffort.logic.ts";

const block = (id: string, role: Block["role"], cwd: string, since: string | null = null) => ({ id, role, cwd, since }) as Block;
const home = (orchestrator: string | null, blocks: Block[], name = "") => ({ name, orchestrator, blocks }) as EffortHome;

test("recent checkouts: orchestrators first, newest first, no burst worktrees, no repeats", () => {
  const homes = [
    home("o1", [block("o1", "orchestrator", "/r/a", "2026-12-07T10:00"), block("x", "agent", "/wt/a-x", "2026-12-07T12:00"), block("s", "shell", "/r/c/", "2026-12-07T13:00")]),
    home("o2", [block("o2", "orchestrator", "/r/b", "2026-12-07T11:00"), block("v", "service", "/r/a", "2026-12-07T09:00")]),
    home(null, [block("z", "agent", "", null)]),
  ];
  assert.deepEqual(recentCheckouts(homes), ["/r/b", "/r/a", "/r/c"]);
  assert.deepEqual(recentCheckouts(homes, 1), ["/r/b"]);
});

test("New effort opened for a project starts in its root, never another project's checkout (EFT-64)", () => {
  // The sidebar's project key: [bridge host, projectKey], a projectKey being [project host, root].
  const alpha = JSON.stringify(["local", JSON.stringify(["local", "/Users/c/alpha"])]);
  const project = newEffortProject(alpha)!;
  assert.deepEqual(project, { key: alpha, host: "local", projectKey: JSON.stringify(["local", "/Users/c/alpha"]), root: "/Users/c/alpha" });
  assert.equal(newEffortDir(project), "/Users/c/alpha");
  // Older summaries carry the root itself as the projectKey.
  assert.equal(newEffortProject(JSON.stringify(["local", "/Users/c/legacy/"]))!.root, "/Users/c/legacy");
  // New effort starts locally: a project on another host is not pre-filled. No project, or an unreadable key, neither.
  assert.equal(newEffortDir(newEffortProject(JSON.stringify(["studio", JSON.stringify(["studio", "/srv/alpha"])]))), "");
  for (const key of [undefined, "", "*sessions", "not json", JSON.stringify(["local", "relative/path"])]) assert.equal(newEffortDir(newEffortProject(key)), "");
  // Beta's worktree was used most recently, yet alpha's root and alpha's own folders come first.
  const homes = [
    home("b", [block("b", "orchestrator", "/Users/c/worktrees/beta-todo-cli", "2026-12-12T12:00")], "beta-todo"),
    home("a", [block("a", "orchestrator", "/Users/c/worktrees/alpha-x", "2026-12-12T09:00"), block("s", "shell", "/Users/c/alpha", "2026-12-12T10:00")], "alpha-x"),
  ];
  assert.deepEqual(recentCheckouts(homes, 8, { root: project.root, mine: new Set(["alpha-x"]) }),
    ["/Users/c/alpha", "/Users/c/worktrees/alpha-x", "/Users/c/worktrees/beta-todo-cli"]);
  assert.deepEqual(recentCheckouts(homes), ["/Users/c/worktrees/beta-todo-cli", "/Users/c/worktrees/alpha-x", "/Users/c/alpha"]);
});

test("the folder list stays whole for a pre-filled or picked folder and narrows to what is typed", () => {
  const folders = ["/Users/c/alpha", "/Users/c/worktrees/alpha-x", "/Users/c/worktrees/beta-todo-cli"];
  assert.deepEqual(folderOptions(folders, ""), folders);
  assert.deepEqual(folderOptions(folders, "/Users/c/alpha"), folders);
  assert.deepEqual(folderOptions(folders, "/Users/c/alpha/"), folders);
  assert.deepEqual(folderOptions(folders, "Beta"), ["/Users/c/worktrees/beta-todo-cli"]);
  assert.deepEqual(folderOptions(folders, "/Users/c/al"), ["/Users/c/alpha"]);
});

test("a new effort's name: plain, and not an effort or session already", () => {
  const efforts = [{ name: "Mac-app", session: "Mac app" }, { name: "Scratch", session: "Scratch" }] as EffortSummary[];
  assert.equal(newEffortProblem("", efforts), null);
  assert.equal(newEffortProblem("Payments v2", efforts), null);
  // The message states the rule the engine enforces: ".", ".." and "-" are refused for their first character.
  for (const bad of ["a/b", " x", "-x", ".x", ".", "..", "-", "a".repeat(65)]) assert.match(newEffortProblem(bad, efforts)!, /^Starts with a letter or digit/);
  for (const taken of ["Mac app", "Mac-app", "Scratch"]) assert.match(newEffortProblem(taken, efforts)!, /taken/);
});

test("a name that differs from an effort's only in case, spaces or punctuation is taken, as the engine says (EFT-343)", () => {
  const efforts = [{ name: "qa-s3-a", session: "qa-s3-a" }] as EffortSummary[];
  for (const name of ["QA-S3-A", "qa-s3 a", "Qa_S3.A"])
    assert.equal(newEffortProblem(name, efforts), `${name} is taken: it differs from qa-s3-a only in case, spaces or punctuation.`, name);
  assert.equal(newEffortProblem("qa-s3-a", efforts), "qa-s3-a is taken.");
  assert.equal(newEffortProblem("qa-s3-b", efforts), null);
});

test("the effort this form is starting is not taken; another effort with that name still is (EFT-274)", () => {
  // The engine announces the new effort before the start returns, so the portfolio already lists it.
  const efforts = [{ name: "qa-live-check", session: "qa-live-check" }, { name: "Scratch", session: "Scratch" }] as EffortSummary[];
  assert.equal(newEffortProblem("qa-live-check", efforts, "qa-live-check"), null);
  // Only the name sent is the form's own: before Start, or after a failed start, the same list says taken.
  assert.match(newEffortProblem("qa-live-check", efforts, null)!, /is taken/);
  assert.match(newEffortProblem("Scratch", efforts, "qa-live-check")!, /is taken/);
  // The naming rule still applies to the name being started.
  assert.match(newEffortProblem("-x", efforts, "-x")!, /^Starts with a letter or digit/);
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
