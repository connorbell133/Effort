import assert from "node:assert/strict";
import test from "node:test";
import type { ActivityIssue, ActivityPR, ProjectActivity } from "../../../../shared/effort.ts";
import { activityView } from "./projectActivity.logic.ts";

test("inclusive cohort, DST calendar days, repo-qualified folders and distinct attributed evidence", () => {
  const start = "2026-11-01T00:00:00Z",
    end = "2026-11-03T00:00:00Z";
  const pr: ActivityPR = {
    repo: "org/one",
    n: 1,
    url: "https://github.com/org/one/pull/1",
    title: "A",
    author: "someone",
    sha: null,
    merged_at: start,
    folders: ["src/main", "src", "src/ui"],
    folders_complete: true,
    efforts: ["ship"],
  };
  const issue: ActivityIssue = {
    id: "one",
    identifier: "ONE-8",
    title: "B",
    url: "https://linear.app/test/issue/ONE-8",
    completed_at: end,
    project: "p",
    milestone: "Beta",
    efforts: [],
  };
  const data: ProjectActivity = {
    project_key: "p",
    start,
    end,
    github: [],
    linear: [],
    prs: [
      pr,
      pr,
      { ...pr, repo: "org/two", url: "two", merged_at: end, efforts: [] },
      { ...pr, url: "old", merged_at: "2026-10-31T23:59:59.999Z" },
    ],
    issues: [issue, issue, { ...issue, id: "late", completed_at: "2026-11-03T00:00:00.001Z" }],
  };
  const utc = activityView(data, "UTC", null),
    pacific = activityView(data, "America/Los_Angeles", null);
  assert.deepEqual(pacific.days, ["2026-10-31", "2026-11-01", "2026-11-02"]);
  assert.deepEqual(utc.days, ["2026-11-01", "2026-11-02", "2026-11-03"]);
  assert.equal(utc.prs.length, 2);
  assert.equal(utc.issues.length, 1);
  assert.equal(pacific.rows.length, 6);
  assert.deepEqual(pacific.rows.find((r) => r.repo === "org/one" && r.folder === "src")?.days.get("2026-10-31"), [pr]);
  assert.deepEqual(pacific.daily.get("2026-11-02")?.issues, [issue]);
  const mine = activityView(data, "UTC", "ship");
  assert.deepEqual(mine.prs, [pr]);
  assert.deepEqual(mine.issues, []);
});
