import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { projectOf } from "./project.ts";

test("project ownership uses common checkout root and host, never a repo basename", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-project-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, "one/repo"), other = join(dir, "two/repo"), tree = join(dir, "tree");
  for (const path of [repo, other]) {
    mkdirSync(path, { recursive: true });
    execFileSync("git", ["-C", path, "init", "-q"]);
  }
  execFileSync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "test"]);
  execFileSync("git", ["-C", repo, "worktree", "add", "-qb", "tree", tree]);
  const actual = projectOf({ checkout: repo });
  assert.deepEqual(projectOf({}, [{ role: "orchestrator", cwd: tree }]), actual);
  assert.notEqual(projectOf({ checkout: other })?.key, actual?.key);
  assert.notEqual(projectOf({ project: { host: "remote", root: repo } })?.key, actual?.key);
  assert.equal(projectOf({ name: "repo", repos: ["owner/repo"] }), null);
  assert.deepEqual(projectOf({ project: { host: "remote", root: "/unmounted/repo" } }), {
    key: JSON.stringify(["remote", "/unmounted/repo"]), name: "repo", host: "remote", root: "/unmounted/repo",
  });
});
