import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initializeProjectGit, projectGitState } from "./projectGit.ts";

test("Git setup is explicit and creates an empty base without adding existing or staged files", t => {
  const root = mkdtempSync(join(tmpdir(), "effort-base-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C",root,...args], { encoding: "utf8" }).trim();
  writeFileSync(join(root, "notes"), "local");
  assert.equal(projectGitState(root), "plain");
  git("init", "-q");
  git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@example.invalid");
  git("add", "notes");
  assert.equal(projectGitState(root), "unborn");
  initializeProjectGit(root);
  const head = git("rev-parse", "HEAD");
  assert.equal(git("ls-tree", "HEAD"), "");
  assert.equal(git("diff", "--cached", "--name-only"), "notes");
  initializeProjectGit(root);
  assert.equal(git("rev-parse", "HEAD"), head);
  mkdirSync(join(root, "child"));
  assert.throws(() => initializeProjectGit(join(root, "child")), /workspace/);
});
