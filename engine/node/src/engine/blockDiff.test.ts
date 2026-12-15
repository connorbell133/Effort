import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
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
    GH_CONFIG_DIR: join(root, "gh-config"), GH_TOKEN: "fixture-owner-token", GH_HOST: "github.com",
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
  const ghLog = join(root, "gh.jsonl");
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
const host = args[2] === "84" ? "git.example.test" : "github.com";
assert.deepEqual(args, ["pr", "diff", args[2], "--repo", host + "/owner/repo", "--color=never"]);
assert.equal(process.env.GH_CONFIG_DIR, ${JSON.stringify(env.GH_CONFIG_DIR)});
assert.equal(process.env.GH_TOKEN, "fixture-owner-token");
require("node:fs").appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + "\\n");
if (args[2] === "83") process.stdout.write("x".repeat(33 * 1024 * 1024));
else if (args[2] === "85") { console.error("HTTP 401"); process.exit(1); }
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
  const archive = (n: number, prUrl = "https://github.com/owner/repo/pull/" + n) => ({
    cwd: join(root, "gone"), prs: [{ n, repo: "owner/repo", url: prUrl, state: "closed" }], branch: "closed",
  });
  effort("Demo", [row("block:shared", work), row("block:missing", join(root, "missing")), row("block:unborn", unborn)], {
    "block:old": archive(82), "block:oversized": archive(83), "block:no-pr": { cwd: join(root, "gone"), prs: [] },
    "block:shared": archive(82),
    "block:closed-worktree": { ...archive(82), cwd: work },
    "block:enterprise": archive(84, "https://git.example.test/owner/repo/pull/84"),
    "block:requires-auth": archive(85),
  });
  effort("Other", [row("block:shared", other)]);
  effort("Named Effort", [row("block:shared", other)]);
  liveRows["Plain Rex Session"] = { blocks: [row("block:shared", other)] };
  put(inventory, liveRows);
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
    assert.equal(await reason({ effort: "block:shared", block: "block:shared" }), "invalid_target");
    assert.equal(await reason({ effort: work, block: "block:shared" }), "invalid_target");
    assert.equal(await reason({ effort: "Absent", block: "block:shared" }), "effort_unavailable");
    assert.equal(await reason({ effort: "Other", block: "block:missing" }), "block_unavailable");
    assert.equal(await reason({ effort: "Demo", block: "block:missing" }), "checkout_unavailable");
    for (const effort of ["Named Effort", "Plain Rex Session"]) {
      const plain = await readBlockDiff({ effort, block: "block:shared" });
      assert.equal(plain.status, "ready");
      assert.deepEqual(plain.diff.files.map(file => file.path), ["a-other-host"]);
    }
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
    const failure = await readBlockDiff({ effort: "Demo", block: "block:requires-auth" });
    assert.equal(failure.status === "unavailable" && failure.reason, "read_failed");
    assert.equal(failure.diff.source, "pr");
    assert.match(failure.diff.note!, /could not authenticate/);
    process.env.GH_HOST = "git.example.test";
    try {
      const result = await readBlockDiff({ effort: "Demo", block: "block:enterprise" });
      assert.equal(result.status, "ready");
      assert.equal(result.diff.base, "https://git.example.test/owner/repo/pull/84");
      assert.match(readFileSync(ghLog, "utf8"), /git\.example\.test\/owner\/repo/);
    } finally {
      process.env.GH_HOST = env.GH_HOST;
    }
    assert.equal(await reason({ effort: "Demo", block: "block:no-pr" }), "no_archived_pr");
    assert.equal(await reason({ effort: "Demo", block: "block:missing" }), "inventory_unavailable");
    put(inventory, liveRows);
  });

  await t.test("dispatches the v1 read through the owner and accepts archives with the Rex link down", { timeout: 15_000 }, async t => {
    const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
    const child = spawn(process.execPath, [entry, "serve"], { stdio: ["pipe", "pipe", "pipe"] });
    const closed = once(child, "close");
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    const stream = createInterface({ input: child.stdout });
    const lines = stream[Symbol.asyncIterator]();
    t.after(async () => {
      child.kill();
      await closed;
      stream.close();
    });
    const next = async (accept: (message: any) => boolean) => {
      for (;;) {
        const row = await lines.next();
        assert.equal(row.done, false, stderr);
        const message = JSON.parse(row.value);
        if (accept(message)) return message;
      }
    };
    const request = async (id: number, fields: object) => {
      child.stdin.write(JSON.stringify({ id, ...fields }) + "\n");
      return next(message => message.id === id);
    };
    const ping = await request(1, { op: "ping" });
    assert.equal(ping.result.protocol.version, 1);
    assert.ok(ping.result.protocol.operations.includes("block.diff"));
    const diff = (id: number, params: object) => request(id, { version: 1, op: "block.diff", params });
    const live = await diff(2, { effort: "Plain Rex Session", block: "block:shared" });
    assert.equal(live.result.status, "ready", stderr);
    assert.deepEqual(live.result.diff.files.map((row: { path: string }) => row.path), ["a-other-host"]);
    assert.equal((await diff(3, { effort: "Other", block: "block:missing" })).result.reason, "block_unavailable");
    assert.equal((await diff(4, { effort: "Demo", block: "block:old", cwd: work })).code, "invalid_request");
    assert.equal((await diff(5, { effort: "Demo@studio", block: "block:old@studio" })).code, "invalid_request");
    rmSync(inventory);
    writeFileSync(ghLog, "");
    const archived = await diff(6, { effort: "Demo", block: "block:old" });
    assert.equal(archived.result.status, "ready");
    assert.equal(archived.result.diff.source, "pr");
    assert.equal(archived.result.diff.base, url);
    assert.deepEqual((await diff(7, { effort: "Demo", block: "block:old" })).result, archived.result);
    assert.equal(readFileSync(ghLog, "utf8").trimEnd().split("\n").length, 1);
    const enterprise = await diff(8, { effort: "Demo", block: "block:enterprise" });
    assert.equal(enterprise.result.status, "unavailable");
    assert.match(enterprise.result.diff.note, /different host from the configured GitHub CLI host/);
    assert.equal(readFileSync(ghLog, "utf8").trimEnd().split("\n").length, 1);
    put(savedState, { archived: {} });
    assert.equal((await diff(9, { effort: "Demo", block: "block:old" })).result.reason, "inventory_unavailable");
    writeFileSync(savedState, before[0] as Buffer);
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
