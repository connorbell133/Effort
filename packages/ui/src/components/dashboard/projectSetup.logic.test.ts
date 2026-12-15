import assert from "node:assert/strict";
import { test } from "node:test";
import { hasProjectSetupProblems, projectSetupProblems } from "./projectSetup.logic.ts";

const valid = {
  name: "Notes",
  folders: [{ path: "/Users/me/Notes", repo: "me/notes", prefixes: ["APP", "WEB-12"] }],
  linear: [{ id: "abc_123-x", name: "Roadmap" }],
};

test("a draft the engine accepts has no problems", () => {
  const problems = projectSetupProblems(valid);
  assert.equal(hasProjectSetupProblems(problems), false);
  assert.deepEqual(problems, { folder: {}, linear: {} });
  assert.equal(hasProjectSetupProblems(projectSetupProblems({ ...valid, name: "x".repeat(128) })), false);
  assert.equal(hasProjectSetupProblems(projectSetupProblems({ ...valid, folders: [{ path: "  /trimmed  " }] })), false);
});

test("an empty or blank name is refused", () => {
  for (const name of ["", "   "]) {
    const problems = projectSetupProblems({ ...valid, name });
    assert.equal(problems.name, "Enter a project name.");
    assert.equal(hasProjectSetupProblems(problems), true);
  }
});

test("a name over the engine's 128-character limit is refused with its length", () => {
  assert.equal(projectSetupProblems({ ...valid, name: "x".repeat(129) }).name, "Use 128 characters or fewer (now 129).");
  assert.equal(projectSetupProblems({ ...valid, name: "x".repeat(300) }).name, "Use 128 characters or fewer (now 300).");
});

test("a relative or empty folder path is refused on that folder only", () => {
  const problems = projectSetupProblems({
    ...valid,
    folders: [{ path: "/ok" }, { path: "relative/path" }, { path: "~/Notes" }, { path: " " }],
  });
  assert.deepEqual(problems.folder, {
    1: { path: "Use a full path that starts with /." },
    2: { path: "Use a full path that starts with /." },
    3: { path: "Enter the folder's full path." },
  });
});

test("a project needs at least one context folder", () => {
  assert.equal(projectSetupProblems({ ...valid, folders: [] }).folders, "Add at least one context folder.");
});

test("repository, prefix and Linear ID formats match the engine", () => {
  const problems = projectSetupProblems({
    name: "Notes",
    folders: [{ path: "/a", repo: "not a repo", prefixes: ["APP", "web"] }],
    linear: [{ id: "" }, { id: "has space" }, { id: "ok-1" }],
  });
  assert.deepEqual(problems.folder[0], {
    repo: "Use owner/repository.",
    prefixes: "Use Linear team keys such as APP (not web).",
  });
  assert.deepEqual(problems.linear, { 0: "Enter the Linear project ID.", 1: "Use only letters, numbers, - and _." });
});
