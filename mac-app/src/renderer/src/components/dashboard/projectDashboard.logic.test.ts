import assert from "node:assert/strict";
import { test } from "node:test";
import type { EffortSummary } from "../../../../shared/effort.ts";
import { projectMembers, effortSetting } from "./projectDashboard.logic.ts";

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
