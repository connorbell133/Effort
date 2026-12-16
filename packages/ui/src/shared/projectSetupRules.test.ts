import assert from "node:assert/strict";
import { test } from "node:test";
import { folderPath, hasProjectSetupProblems, projectSetup, projectSetupProblemText, type ProjectSetupValue } from "./projectSetupRules.ts";

const valid: ProjectSetupValue = {
  name: "Notes",
  folders: [{ path: "/Users/me/Notes", repo: "me/notes", prefixes: ["APP", "WEB-12"] }],
  linear_projects: [{ id: "abc_123-x", name: "Roadmap" }],
};
const problems = (draft: Record<string, unknown>) => projectSetup({ ...valid, ...draft }).problems;

test("a setup the engine accepts has no problems and is stored as given", () => {
  const { value, problems: found } = projectSetup(valid);
  assert.deepEqual(found, { folder: {}, linear: {} });
  assert.deepEqual(value, valid);
  assert.equal(hasProjectSetupProblems(problems({ name: "x".repeat(128) })), false);
});

test("an empty or blank name is refused; a padded one is stored trimmed (EFT-296)", () => {
  for (const name of ["", "   "]) assert.equal(problems({ name }).name, "Enter a project name.");
  assert.equal(projectSetup({ ...valid, name: "  qa-s1-pad  " }).value.name, "qa-s1-pad");
  assert.equal(hasProjectSetupProblems(problems({ name: "  " + "x".repeat(128) + "  " })), false);
});

test("a name over 128 characters is refused with its length", () => {
  assert.equal(problems({ name: "x".repeat(129) }).name, "Use 128 characters or fewer (now 129).");
});

test("folder paths are absolute and stored without trailing or repeated slashes", () => {
  assert.equal(folderPath(" /work//app/./ "), "/work/app");
  assert.equal(folderPath("/"), "/");
  assert.equal(folderPath("relative"), null);
  assert.equal(folderPath("/work/../etc"), null);
  assert.deepEqual(problems({ folders: [{ path: "/ok" }, { path: "relative/path" }, { path: "~/Notes" }, { path: " " }, { path: "/a/../b" }] }).folder, {
    1: { path: "Use a full path that starts with /." },
    2: { path: "Use a full path that starts with /." },
    3: { path: "Enter the folder's full path." },
    4: { path: "Use a full path without \"..\"." },
  });
  assert.equal(problems({ folders: [] }).folders, "Add at least one context folder.");
});

test("the same folder twice, a trailing-slash copy of it included, is refused on the copy (EFT-296)", () => {
  const found = problems({ folders: [{ path: "/Users/me/Effort" }, { path: "/Users/me/Effort/" }, { path: "/Users/me/Other" }] });
  assert.deepEqual(found.folder, { 1: { path: "Same folder as context folder 1." } });
});

test("Linear prefixes are trimmed and kept once each; empty items are dropped (EFT-296)", () => {
  const { value, problems: found } = projectSetup({ ...valid, folders: [{ path: "/a", prefixes: ["APP", " APP", "", "WEB"] }] });
  assert.deepEqual(found.folder, {});
  assert.deepEqual(value.folders, [{ path: "/a", prefixes: ["APP", "WEB"] }]);
  assert.deepEqual(projectSetup({ ...valid, folders: [{ path: "/a", prefixes: ["", " "], repo: " " }] }).value.folders, [{ path: "/a" }]);
});

test("repository, prefix, Linear ID and display name have formats and length limits (EFT-296)", () => {
  const found = problems({
    folders: [{ path: "/a", repo: "not a repo", prefixes: ["APP", "web"] }, { path: "/b", repo: "o/" + "r".repeat(200), prefixes: ["A" + "1".repeat(40)] }],
    linear_projects: [{ id: "" }, { id: "has space" }, { id: "x".repeat(2000) }, { id: "ok-1", name: "n".repeat(1000) }, { id: "ok-1" }],
  });
  assert.deepEqual(found.folder, {
    0: { repo: "Use owner/repository.", prefixes: "Use Linear team keys such as APP (not web)." },
    1: { repo: "Use 140 characters or fewer (now 202).", prefixes: "Use 32 characters or fewer per prefix." },
  });
  assert.deepEqual(found.linear, {
    0: { id: "Enter the Linear project ID." },
    1: { id: "Use only letters, numbers, - and _." },
    2: { id: "Use 128 characters or fewer (now 2000)." },
    3: { name: "Use 128 characters or fewer (now 1000)." },
    4: { id: "Same project as Linear project 4." },
  });
});

test("Linear IDs and names are trimmed; an empty name is dropped", () => {
  assert.deepEqual(projectSetup({ ...valid, linear_projects: [{ id: " p1 ", name: "  " }] }).value.linear_projects, [{ id: "p1" }]);
});

test("values from outside the form are checked too: the engine's refusal names each field as the form does", () => {
  const found = projectSetup({ name: 7, folders: [{ path: "/a", extra: 1 }, "x"], linear_projects: "nope" }).problems;
  assert.equal(projectSetupProblemText(found), [
    "Project name: Enter a project name.",
    "Linear projects: Expected a list of Linear projects.",
    "Context folder 1 path: Unsupported folder field: extra.",
    "Context folder 2 path: Expected a folder with a path.",
  ].join("\n"));
});
