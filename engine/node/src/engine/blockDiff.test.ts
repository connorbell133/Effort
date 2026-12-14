import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { capBlockDiffFiles, MAX_FILE_LINES, parseBlockDiffPatch } from "./blockDiffPatch.ts";

const patch = `diff --git a/z b/z
--- a/z
+++ b/z
@@ -1 +1,2 @@
-old
+new
+++ content
diff --git a/old name b/new name
similarity index 100%
rename from old name
rename to new name
diff --git a/deleted b/deleted
deleted file mode 100644
--- a/deleted
+++ /dev/null
@@ -1 +0,0 @@
-old
diff --git "a/icon\\011\\303\\251" "b/icon\\011\\303\\251"
new file mode 100644
Binary files /dev/null and "b/icon\\011\\303\\251" differ
diff --git a/nested/.JJ/data b/nested/.JJ/data
--- a/nested/.JJ/data
+++ b/nested/.JJ/data
@@ -1 +1 @@
-secret
+different
`;

test("patches preserve Git paths, full counts, whole hunks and binary summaries", () => {
  const { files } = capBlockDiffFiles(parseBlockDiffPatch(patch));
  assert.deepEqual(files.map(f => [f.path, f.old_path, f.status, f.additions, f.deletions, f.binary]), [
    ["deleted", null, "deleted", 0, 1, false],
    ["icon\té", null, "added", 0, 0, true],
    ["new name", "old name", "renamed", 0, 0, false],
    ["z", null, "modified", 2, 1, false],
  ]);
  assert.equal(files[1]!.patch, "");
  assert.match(files.at(-1)!.patch, /\+\+\+ content/);

  const [large] = parseBlockDiffPatch(`diff --git a/file b/file
--- a/file
+++ b/file
@@ -1 +1,2 @@
 existing
+kept
@@ -10 +11,${MAX_FILE_LINES + 1} @@
 existing
${"+oversized\n".repeat(MAX_FILE_LINES)}`);
  assert.equal(large!.additions, MAX_FILE_LINES + 1);
  assert.equal(large!.truncated, true);
  assert.match(large!.patch, /\+kept/);
  assert.doesNotMatch(large!.patch, /oversized/);
  const limited = capBlockDiffFiles([{ ...large!, patch: "é".repeat(2 << 20) }]);
  assert.equal(limited.files[0]!.patch, "");
  assert.match(limited.note!, /too large/);
  const tooMany = capBlockDiffFiles(Array.from({ length: 501 }, (_, i) => ({ ...large!, path: String(i).padStart(3, "0") })).reverse());
  assert.equal(tooMany.files[0]!.path, "000");
  assert.equal(tooMany.files.length, 500);
  assert.match(tooMany.note!, /1 more files/);
});

test("the owning host computes bounded live and archived diffs without editing state or worktrees", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "effort-block-diff-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "effort-home");
  const state = join(root, "state");
  const tools = join(root, "tools");
  const env = {
    REX_EFFORT_HOME: home, REX_EFFORT_STATE: state, HOME: root,
    PATH: tools + ":" + process.env.PATH, GIT_CONFIG_NOSYSTEM: "1",
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const dir of [join(home, "efforts"), join(home, "projects"), state, tools]) mkdirSync(dir, { recursive: true });
  const put = (path: string, value: object) => writeFileSync(path, JSON.stringify(value));
  const command = (name: string, content: string) => writeFileSync(join(tools, name), `#!${process.execPath}\n${content}`, { mode: 0o755 });
  const git = (cwd: string, ...args: string[]) => execFileSync("git", [
    "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-C", cwd, ...args,
  ], { encoding: "utf8", stdio: "pipe" }).trim();
  const inventory = join(root, "inventory.json");
  const liveRows: Record<string, { blocks: object[] }> = {};
  command("rex", `
const { readFileSync } = require("node:fs");
const args = process.argv.slice(2);
const rows = JSON.parse(readFileSync(${JSON.stringify(inventory)}, "utf8"));
if (args[0] === "session" && args[1] === "list") {
  console.log(JSON.stringify({ sessions: Object.keys(rows).map(name => ({ label: name, session_id: name })) }));
} else if (args[0] === "do" && args[1] === "-s" && Object.hasOwn(rows, args[2])) {
  console.log(JSON.stringify(rows[args[2]]));
} else {
  process.exit(1);
}
`);
  command("gh", `
const args = process.argv.slice(2);
const assert = require("node:assert/strict");
assert.deepEqual(args, ["pr", "diff", args[2], "--repo", "owner/repo", "--color=never"]);
if (args[2] === "83") process.stdout.write("x".repeat(33 * 1024 * 1024));
else process.stdout.write(${JSON.stringify(patch)});
`);
  const row = (id: string, cwd: string) => ({
    block: { block_id: id, creator_name: "com.superlogical.terminal", label: "Worker" },
    process: { foreground: { cwd, name: "node" } },
  });
  const effort = (name: string, blocks: object[], archive: object = {}, config: object = {}) => {
    put(join(home, "efforts", name + ".json"), { session: "session:" + name, ...config });
    mkdirSync(join(state, name));
    put(join(state, name, "state.json"), { archived: archive });
    liveRows["session:" + name] = { blocks };
    put(inventory, liveRows);
  };
  const { readBlockDiff } = await import("./blockDiff.ts");
  const reason = async (target: Parameters<typeof readBlockDiff>[0], host?: string) => {
    const out = await readBlockDiff(target, host);
    assert.equal(out.status, "unavailable");
    return out.reason;
  };

  const main = join(root, "main");
  const work = join(root, "work");
  const other = join(root, "other");
  const unborn = join(root, "unborn");
  git(root, "init", "-q", "-b", "main", main);
  writeFileSync(join(main, "z-tracked"), "before\n");
  writeFileSync(join(main, "bin"), Buffer.from([0, 1, 2]));
  git(main, "add", ".");
  git(main, "commit", "-qm", "Base");
  git(main, "remote", "add", "origin", main);
  git(main, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(main, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git(main, "worktree", "add", "-qb", "work", work);
  git(main, "worktree", "add", "-qb", "other", other);
  writeFileSync(join(work, "m-feature"), "committed\n");
  git(work, "add", "m-feature");
  git(work, "commit", "-qm", "Feature");
  writeFileSync(join(work, "z-tracked"), "changed\n");
  writeFileSync(join(work, "bin"), Buffer.from([0, 2, 3]));
  writeFileSync(join(work, "a untracked"), "new\n");
  writeFileSync(join(work, "large"), Buffer.alloc((1 << 20) + 1));
  writeFileSync(join(work, "-"), "dash\n");
  symlinkSync("/not/this/checkout", join(work, "link"));
  mkdirSync(join(work, "sub", ".jj"), { recursive: true });
  writeFileSync(join(work, "sub", ".jj", "state"), "private\n");
  writeFileSync(join(other, "a-other-host"), "new\n");
  git(root, "init", "-q", "-b", "main", unborn);
  writeFileSync(join(unborn, "staged"), "first\n");
  git(unborn, "add", "staged");

  const url = "https://github.com/owner/repo/pull/82";
  const archive = (n: number) => ({
    cwd: join(root, "gone"), prs: [{ n, repo: "owner/repo", url, state: "closed" }], branch: "closed",
  });
  effort("Demo", [row("block:shared", work), row("block:missing", join(root, "missing")), row("block:unborn", unborn)], {
    "block:old": archive(82), "block:oversized": archive(83), "block:no-pr": { cwd: join(root, "gone"), prs: [] },
    "block:shared": archive(82),
    "block:closed-worktree": { ...archive(82), cwd: work },
  });
  effort("Other", [row("block:shared", other)]);
  const savedState = join(state, "Demo", "state.json");
  const index = git(work, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const before = [readFileSync(savedState), readFileSync(index), statSync(index).mtimeMs, git(work, "rev-parse", "HEAD")];

  await t.test("reads the exact selected worktree and preserves branch, binary, untracked and caps", async () => {
    const selected = await readBlockDiff({ effort: "Demo@studio", block: "block:shared@studio" }, "studio");
    assert.equal(selected.status, "ready");
    const diff = selected.diff;
    assert.deepEqual([diff.source, diff.base, diff.branch, diff.comparison], ["checkout", "origin/main", "work", "merge-base with origin/main"]);
    assert.deepEqual(diff.files.map(f => f.path), ["-", "a untracked", "bin", "large", "link", "m-feature", "z-tracked"]);
    assert.equal(diff.files.find(f => f.path === "bin")!.binary, true);
    assert.equal(diff.files.find(f => f.path === "large")!.truncated, true);
    assert.equal(diff.files.find(f => f.path === "large")!.patch, "");
    assert.deepEqual(
      (await readBlockDiff({ effort: "Other@office", block: "block:shared@office" }, "office")).diff.files.map(f => f.path),
      ["a-other-host"],
    );
    assert.equal(await reason({ effort: "Demo@studio", block: "block:shared@office" }, "studio"), "wrong_host");
    assert.equal(await reason({ effort: "Demo@studio", block: "block:shared@studio" }), "wrong_host");
    assert.equal(await reason({ effort: "Demo", block: "Worker" }), "invalid_target");
    assert.equal(await reason({ effort: work, block: "block:shared" }), "invalid_target");
    assert.equal(await reason({ effort: "Absent", block: "block:shared" }), "effort_unavailable");
    assert.equal(await reason({ effort: "Other", block: "block:missing" }), "block_unavailable");
    assert.equal(await reason({ effort: "Demo", block: "block:missing" }), "checkout_unavailable");
    const unbornDiff = await readBlockDiff({ effort: "Demo", block: "block:unborn" });
    assert.equal(unbornDiff.diff.comparison, "empty tree");
    assert.deepEqual(unbornDiff.diff.files.map(f => [f.path, f.status]), [["staged", "added"]]);
    assert.deepEqual([readFileSync(savedState), readFileSync(index), statSync(index).mtimeMs, git(work, "rev-parse", "HEAD")], before);
  });

  await t.test("reads recorded PRs without Rex or a checkout and reports oversized output", async () => {
    rmSync(inventory);
    assert.equal((await readBlockDiff({ effort: "Demo", block: "block:closed-worktree" })).diff.source, "checkout");
    const result = await readBlockDiff({ effort: "Demo", block: "block:old" });
    assert.equal(result.status, "ready");
    assert.deepEqual([result.diff.source, result.diff.base, result.diff.branch], ["pr", url, "closed"]);
    assert.deepEqual(result.diff.files.map(f => f.path), ["deleted", "icon\té", "new name", "z"]);
    assert.equal(await reason({ effort: "Demo", block: "block:oversized" }), "too_large");
    assert.equal(await reason({ effort: "Demo", block: "block:no-pr" }), "no_archived_pr");
    assert.equal(await reason({ effort: "Demo", block: "block:missing" }), "inventory_unavailable");
    put(inventory, liveRows);
  });

  await t.test("reads an opted-in recorded Jujutsu change without taking a snapshot", async () => {
    const jj = join(root, "jj-work");
    mkdirSync(join(jj, ".jj"), { recursive: true });
    const marker = join(jj, ".jj", "operation");
    writeFileSync(marker, "unchanged");
    const key = JSON.stringify(["local", jj]);
    const project = join(home, "projects", createHash("sha256").update(key).digest("hex") + ".json");
    const settings = { key, host: "local", root: jj, jj_enabled: true };
    put(project, settings);
    effort("Recorded", [row("block:jj", jj)], {}, { project: { root: jj, host: "local" } });
    command("jj", `
require("node:assert/strict").deepEqual(process.argv.slice(2), [
  "--at-op=@", "--ignore-working-copy", "--no-pager", "--color=never", "diff", "--git", "-r", "@",
]);
require("node:assert/strict").equal(process.cwd(), ${JSON.stringify(jj)});
process.stdout.write(${JSON.stringify(patch)});
`);
    const target = { effort: "Recorded", block: "block:jj" };
    assert.equal(await reason(target), "recorded_change_required");
    const got = await readBlockDiff({ ...target, recorded: true });
    assert.equal(got.status, "ready");
    assert.deepEqual(got.diff.jj, { projectKey: key, enabled: true, colocated: false });
    assert.match(got.diff.note!, /after jj snapshots/);
    assert.equal(got.diff.files.length, 4);
    assert.equal(readFileSync(marker, "utf8"), "unchanged");
    command("jj", `console.error("The @ expression resolved to more than one operation"); process.exit(1);`);
    assert.equal(await reason({ ...target, recorded: true }), "jj_ambiguous");
    put(project, { ...settings, jj_enabled: false });
    assert.equal(await reason({ ...target, recorded: true }), "jj_disabled");
  });
});
