import assert from "node:assert/strict";
import test from "node:test";
import type { EffortSummary } from "../../../../../engine/node/src/shared/effort.ts";
import { openPickerProject, pickerProjects, projectPath } from "./ProjectPicker.logic.ts";

const effort = (name: string, extra: Partial<EffortSummary> = {}): EffortSummary => ({
  name, session: name, host: "local", effort: true, live: true, archived: null, problems: [],
  needs_you: 0, live_bursts: 0, merge_ready: 0, last_activity: null, orchestrator: null,
  projectKey: '["local","/repos/Effort"]', projectName: "Effort", ...extra,
});

test("picker uses real project identities, excludes archives and keeps unowned sessions searchable", () => {
  const rows = [effort("Work"), effort("Lead", { isProjectLead: true }),
    effort("Same name", { projectKey: '["local","/other/Effort"]' }),
    effort("Remote", { host: "dev", projectKey: '["dev","/repos/Effort"]' }),
    effort("Old", { archived: "2026-12-01", projectKey: "/old" }),
    effort("Plain", { effort: false, projectKey: undefined })];
  const all = pickerProjects(rows, "");
  assert.equal(all.projects.length, 3);
  assert.equal(all.ungrouped[0]?.session, "Plain");
  assert.equal(all.projects.find((p) => p.lead)?.efforts[0]?.name, "Work");
  assert.equal(pickerProjects(rows, " /OTHER ").projects.length, 1);
  assert.equal(pickerProjects(rows, "dev").projects[0]?.host, "dev");
  assert.equal(pickerProjects(rows, "PLAIN").ungrouped.length, 1);
  assert.deepEqual(pickerProjects([], ""), { projects: [], ungrouped: [] });
  assert.equal(projectPath(all.projects.find((p) => p.lead)!), "/repos/Effort");
  assert.equal(projectPath(pickerProjects([effort("Legacy", { projectKey: "/legacy" })], "").projects[0]!), "/legacy");
});

test("explicit selection validates a cached local lead and routes to its current block", async () => {
  const project = pickerProjects([effort("Work"), effort("Lead", { isProjectLead: true, orchestrator: "block:lead" })], "").projects[0]!;
  const unexpected = async () => { assert.fail("Existing lead must be reused"); };
  assert.deepEqual(await openPickerProject(project, { openProjectLead: async name => {
    assert.equal(name, "Lead");
    return { name: "Current", session: "Current", path: "/fixture/current", orchestrator: "block:new" };
  }, board: unexpected }), { host: "local", effort: "Current", block: "block:new" });
  project.lead!.host = "remote";
  assert.deepEqual(await openPickerProject(project, { openProjectLead: unexpected, board: unexpected }),
    { host: "remote", effort: "Lead", block: "block:lead" });
});

test("first explicit selection creates through the supplied helper and opens the returned lead immediately", async () => {
  const project = pickerProjects([effort("Ordinary", { orchestrator: "block:ordinary" })], "").projects[0]!;
  let calls = 0;
  const route = await openPickerProject(project, {
    openProjectLead: async (name, host) => {
      calls++;
      assert.deepEqual([name, host], ["Ordinary", "local"]);
      return { name: "Dedicated", session: "Dedicated", path: "/fixture/lead.json", orchestrator: "block:new", host: "local" };
    },
    board: async () => { assert.fail("Returned lead needs no board lookup"); },
  });
  assert.equal(calls, 1);
  assert.deepEqual(route, { host: "local", effort: "Dedicated", block: "block:new" });
});

test("unavailable leads surface errors without substituting an ordinary effort", async () => {
  const project = pickerProjects([effort("Lead", { isProjectLead: true, live: false }), effort("Work")], "").projects[0]!;
  await assert.rejects(openPickerProject(project, {
    openProjectLead: async (name) => { assert.equal(name, "Lead"); throw new Error("Lead is stopped"); },
    board: async () => { assert.fail("Failed lead must not open a board"); },
  }), /stopped/);
  await assert.rejects(openPickerProject(project, { board: async () => null }), /cannot open/);
});

test("chooser value synchronization does not create a lead; keyboard item commit does", async () => {
  const project = pickerProjects([effort("Ordinary")], "").projects[0]!;
  let calls = 0;
  const bridge = {
    openProjectLead: async () => { calls++; return { name: "Dedicated", session: "Dedicated", path: "/fixture/lead.json", orchestrator: "block:new", host: "local" }; },
    board: async () => { assert.fail("No board lookup needed"); },
  };
  assert.equal(await openPickerProject(project, bridge, "none"), null);
  assert.equal(await openPickerProject(project, bridge, "list-navigation"), null);
  assert.equal(calls, 0);
  assert.deepEqual(await openPickerProject(project, bridge, "item-press"), { host: "local", effort: "Dedicated", block: "block:new" });
  assert.equal(calls, 1);
});
