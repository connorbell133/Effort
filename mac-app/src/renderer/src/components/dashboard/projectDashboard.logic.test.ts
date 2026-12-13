import assert from "node:assert/strict";
import { test } from "node:test";
import type { EffortSummary } from "../../../../../../engine/node/src/shared/effort.ts";
import { projectMembers, effortSetting, needLine, projectNeeds } from "./projectDashboard.logic.ts";

test("project dashboard uses the raw project identity, includes a lead, and never matches a wrapped sidebar key", () => {
  const key = JSON.stringify(["local", "/project"]);
  const members = [
    { name: "one", host: "local", projectKey: key },
    { name: "lead", host: "local", projectKey: key, isProjectLead: true },
    {
      name: "other",
      host: "remote",
      projectKey: JSON.stringify(["remote", "/project"]),
    },
    { name: "unknown", host: "local" },
  ] as EffortSummary[];
  assert.deepEqual(
    projectMembers(members, key).map((e) => e.name),
    ["one", "lead"],
  );
  assert.deepEqual(projectMembers(members, JSON.stringify(["local", key])), []);
  assert.deepEqual(
    projectMembers(members.slice(0, 1), key).map((e) => e.name),
    ["one"],
  );
});

test("effort settings retain execution controls and exclude project setup", () => {
  for (const key of [
    "orchestrator",
    "tickets",
    "nudge_after",
    "recorder",
    "merge_ready",
  ])
    assert.equal(effortSetting(key), true, key);
  for (const key of [
    "project",
    "project.root",
    "checkout",
    "repos",
    "tickets_dir",
    "burst.default",
    "burst.profiles.ui.model",
    "burst.agents.codex.cmd",
  ])
    assert.equal(effortSetting(key), false, key);
});

test("project Needs you counts the Team Lead's problems and open asks; nothing needs you only when none has either", () => {
  const e = (name: string, over: Partial<EffortSummary> = {}) =>
    ({ name, session: name, host: "local", problems: [], needs_you: 0, merge_ready: 0, inbox: [], ...over }) as EffortSummary;
  // P1 #2: the lead lost its connection, so its collect failed and its inbox is unknown (null): needs_you reads 0.
  const lead = e("lead", { isProjectLead: true, inbox: null, problems: ["collect failed: lost connection"] });
  const merge = e("work", { inbox: [{ id: "pr:1", kind: "merge", block: "b", title: "MERGE #33", text: "" }], merge_ready: 1 });
  const quiet = e("quiet", { inbox: [{ id: "done:b", kind: "done", block: "b", title: "DONE", text: "" }] });
  const needs = projectNeeds([lead, merge, quiet]);
  assert.deepEqual(needs.map((n) => [n.effort.name, n.asks, n.problems.length]), [["lead", 0, 1], ["work", 1, 0]]);
  assert.equal(needLine(needs[0]!), "Problem: collect failed: lost connection");
  assert.equal(needLine(needs[1]!), "1 needs attention · 1 ready to merge");
  assert.deepEqual(projectNeeds([quiet]), [], "a completion report is not an ask");
});
