import assert from "node:assert/strict";
import { test } from "node:test";

import { burstValueProblem, configNameProblem, listProblem, profileDirProblem, promptNameProblem } from "./configRules.ts";

test("a profile name follows one rule, and its refusal says which (EFT-291)", () => {
  assert.equal(configNameProblem("a/b"), "Letters, digits, - and _ only: profile names can't contain “/”.");
  assert.equal(configNameProblem("a b.c", { noun: "harness" }), "Letters, digits, - and _ only: harness names can't contain spaces or “.”.");
  assert.equal(configNameProblem("__proto__"), "__proto__ is a reserved name.");
  assert.equal(configNameProblem("constructor", { project: true }), "constructor is a reserved name.");
  assert.equal(configNameProblem("orchestrator", { project: true }), "orchestrator is reserved for the effort's own orchestrator.");
  assert.equal(configNameProblem("project_lead", { project: true }), "project_lead is reserved for the effort's own project lead.");
  assert.equal(configNameProblem("orchestrator"), null, "only a project profile reserves it");
  assert.equal(configNameProblem("ui", { taken: ["ui", "backend"] }), "A profile named ui already exists.");
  // Keys are exact, but UI beside ui reads as one profile: a new name must differ by more than case.
  assert.equal(configNameProblem("UI", { taken: ["ui"] }), "A profile named ui already exists; names must differ by more than case.");
  assert.equal(configNameProblem("Ui-2", { noun: "harness", taken: ["ui"] }), null);
  assert.equal(configNameProblem("x".repeat(64)), null);
  assert.equal(configNameProblem("x".repeat(500)), "64 characters at most.");
  assert.equal(configNameProblem(""), "Name the profile.");
});

test("a prompt is a file name in the prompts folder; a folder is absolute; a list has no repeats (EFT-308)", () => {
  for (const ok of ["ui.md", "my_prompt.txt", ""]) assert.equal(promptNameProblem(ok), null, ok);
  for (const bad of ["../../etc/passwd", "/etc/passwd", "~/x.md", "sub/x.md", "a\\b", "..", ".hidden", "-x"])
    assert.ok(promptNameProblem(bad), bad);
  for (const ok of ["/Users/me/proofs", "~/.rex-effort/proofs", "/nonexistent/qa", ""]) assert.equal(profileDirProblem(ok), null, ok);
  for (const bad of ["relative/dir", "~x", "./x", "/tmp/../etc"]) assert.ok(profileDirProblem(bad), bad);
  assert.equal(listProblem(["a", "b"]), null);
  assert.equal(listProblem(["a", "b", "a", "b"]), "Listed more than once: a, b.");
  assert.equal(listProblem(["a", " "]), "An item is empty.");
  assert.equal(listProblem(["a", 1]), "Expected a list of text items.");
});

test("a write is judged at any depth: a whole profile, one field, the policy or its list", () => {
  assert.equal(burstValueProblem(["profiles", "ui", "dir"], "rel"), "Profile ui dir: An absolute folder, starting with / or ~/.");
  assert.match(burstValueProblem(["profiles", "ui"], { agent: "claude", prompt: "../x" })!, /^Profile ui prompt: /);
  assert.match(burstValueProblem(["profiles"], { ui: { skills: ["a", "a"] } })!, /^Profile ui skills: Listed more than once/);
  assert.match(burstValueProblem(["checkout_policy"], { pinned: ["/x", "/x"] })!, /^Checkout policy pinned: /);
  assert.match(burstValueProblem(["checkout_policy", "protected"], ["main", "main"])!, /^Checkout policy protected: /);
  assert.equal(burstValueProblem(["profiles", "ui", "model"], ""), null);
  assert.equal(burstValueProblem(["texts", "kickoff"], "../x"), null, "other settings have no content rule here");
});
