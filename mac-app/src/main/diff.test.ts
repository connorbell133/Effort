import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { capFiles, checkoutDiff, MAX_FILE_LINES, MAX_FILES, parsePatch } from "./diff.ts";

const PATCH = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@
 keep
-old
+new
+++ looks like a header
diff --git a/old name.md b/new name.md
similarity index 90%
rename from old name.md
rename to new name.md
--- a/old name.md
+++ b/new name.md
@@ -1 +1 @@
-x
+y
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/logo.png b/logo.png
new file mode 100644
Binary files /dev/null and b/logo.png differ
`;

test("parsePatch: paths, status, counts and binary per file", () => {
  const files = parsePatch(PATCH);
  assert.deepEqual(
    files.map((f) => [f.path, f.old_path, f.status, f.additions, f.deletions, f.binary, f.truncated]),
    [
      ["src/a.ts", null, "modified", 2, 1, false, false],
      ["new name.md", "old name.md", "renamed", 1, 1, false, false],
      ["gone.txt", null, "deleted", 0, 1, false, false],
      ["logo.png", null, "added", 0, 0, true, false],
    ],
  );
  assert.ok(files[0]!.patch.startsWith("diff --git a/src/a.ts") && files[0]!.patch.endsWith("+++ looks like a header\n"));
  assert.equal(files[3]!.patch, "");
});

test("parsePatch: a file over MAX_FILE_LINES keeps whole hunks only, and its full counts", () => {
  const hunk = (n: number) => [`@@ -1,${n} +1,${n} @@`, ...Array.from({ length: n }, () => "+x")].join("\n");
  const big = `diff --git a/f b/f\n--- a/f\n+++ b/f\n${hunk(10)}\n${hunk(MAX_FILE_LINES)}\n`;
  const [f] = parsePatch(big);
  assert.equal(f!.additions, 10 + MAX_FILE_LINES);
  assert.ok(f!.truncated);
  assert.equal(f!.patch.split("\n").filter((l) => l.startsWith("@@")).length, 1);
});

test("capFiles: past MAX_FILES not listed, and a note", () => {
  const f = parsePatch(PATCH)[0]!;
  const { files, note } = capFiles(Array.from({ length: MAX_FILES + 2 }, () => f));
  assert.equal(files.length, MAX_FILES);
  assert.match(note!, /2 more files/);
  assert.equal(capFiles([f]).note, null);
});

test("checkoutDiff: the branch against origin's default branch, plus uncommitted and untracked files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-diff-"));
  try {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "pipe" }).toString();
    const origin = join(dir, "origin.git");
    const work = join(dir, "work");
    git(dir, "init", "--bare", origin);
    git(dir, "clone", "-q", origin, work);
    writeFileSync(join(work, "a.txt"), "one\n");
    git(work, "add", ".");
    git(work, "commit", "-qm", "base");
    git(work, "push", "-q", "origin", "HEAD:main");
    git(work, "remote", "set-head", "origin", "main");
    git(work, "checkout", "-qb", "feature");
    writeFileSync(join(work, "b.txt"), "committed\n");
    git(work, "add", ".");
    git(work, "commit", "-qm", "feature");
    writeFileSync(join(work, "a.txt"), "one\ntwo\n"); // uncommitted
    writeFileSync(join(work, "new file.txt"), "untracked\n");
    const d = (await checkoutDiff(join(work)))!;
    assert.deepEqual([d.source, d.base, d.branch, d.note, d.comparison], ["checkout", "origin/main", "feature", null, "merge-base with origin/main"]);
    assert.deepEqual(
      d.files.map((f) => [f.path, f.status, f.additions, f.deletions]).sort(),
      [
        ["a.txt", "modified", 1, 0],
        ["b.txt", "added", 1, 0],
        ["new file.txt", "added", 1, 0],
      ],
    );
    assert.equal(git(work, "status", "--porcelain").includes("new file.txt"), true); // nothing was staged
    assert.equal(await checkoutDiff(dir), null); // not a checkout
    assert.equal(await checkoutDiff(join(dir, "missing")), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("jj Changes reads only the recorded change and keeps errors visible inside an outer Git repo", async (t) => {
  const { mkdirSync } = await import("node:fs");
  const root = mkdtempSync(join(tmpdir(), "effort-jj-diff-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  execFileSync("git", ["init", "-q", root]);
  const workspace = join(root, "inner"), metadata = join(workspace, ".jj");
  mkdirSync(metadata, { recursive: true });
  writeFileSync(join(metadata, "secret"), "metadata");
  writeFileSync(join(root, "outer"), "outer");
  assert.deepEqual((await checkoutDiff(root))?.files.map((f) => f.path), ["outer"]);
  const oldPath = process.env.PATH;
  t.after(() => { process.env.PATH = oldPath; });
  process.env.PATH = root;
  const enabled = () => ({ projectKey: "test", enabled: true });
  const missing = await checkoutDiff(workspace, true, enabled);
  assert.equal(missing?.source, "jj");
  assert.match(missing.note!, /install jj/i);
  const fake = join(root, "jj");
  writeFileSync(fake, `#!${process.execPath}
import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(join(root, "called"))}, process.cwd());
if (process.cwd() !== ${JSON.stringify(realpathSync(workspace))}) process.exit(2);
if (process.argv.slice(2).join(" ") !== "--at-op=@ --ignore-working-copy --no-pager --color=never diff --git -r @") process.exit(1);
process.stdout.write(${JSON.stringify(PATCH)});
`, { mode: 0o755 });
  mkdirSync(join(workspace, "nested"));
  for (const request of [false, true]) {
    const disabled = await checkoutDiff(workspace, request, () => ({ projectKey: "test", enabled: false }));
    assert.equal(disabled?.source, null);
    assert.equal((await checkoutDiff(workspace, request))?.source, null);
  }
  await checkoutDiff(workspace, false, enabled);
  assert.equal(existsSync(join(root, "called")), false);
  const recorded = await checkoutDiff(join(workspace, "nested"), true, enabled);
  assert.ok(existsSync(join(root, "called")));
  assert.deepEqual(recorded?.files, parsePatch(PATCH));
  assert.match(recorded.note!, /after jj snapshots/);
  writeFileSync(fake, "#!/bin/sh\nexit 0\n");
  assert.match((await checkoutDiff(workspace, true, enabled))?.note ?? "", /No changes in the last jj snapshot/);
  writeFileSync(fake, `#!/bin/sh\necho 'Error: The "@" expression resolved to more than one operation' >&2\nexit 1\n`);
  const ambiguous = await checkoutDiff(workspace, true, enabled);
  assert.match(ambiguous?.note ?? "", /multiple operation heads/);
  assert.doesNotMatch(ambiguous!.note!, /No changes/);
});

test("a jj refresh leaves concurrent operation heads intact and reports the ambiguity", async (t) => {
  if ((spawnSync("jj", ["--version"]).error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return t.skip("jj is unavailable");
  const root = mkdtempSync(join(tmpdir(), "effort-jj-heads-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "repo");
  const env = { ...process.env, JJ_CONFIG: join(root, "config.toml"), JJ_USER: "Fixture", JJ_EMAIL: "test@example.com" };
  writeFileSync(env.JJ_CONFIG, "");
  const previous = process.env.JJ_CONFIG;
  process.env.JJ_CONFIG = env.JJ_CONFIG;
  t.after(() => { if (previous === undefined) delete process.env.JJ_CONFIG; else process.env.JJ_CONFIG = previous; });
  const jj = (...args: string[]) => execFileSync("jj", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
  execFileSync("jj", ["git", "init", "--no-colocate", cwd], { env, stdio: "pipe" });
  const base = jj("--at-op=@", "--ignore-working-copy", "op", "log", "--no-graph", "-n1", "-T", "id");
  jj("describe", "-m", "first");
  jj("--at-op=" + base, "describe", "-m", "second");
  // Inspect the store directly: a default jj query can itself reconcile these heads.
  const heads = () => readdirSync(join(cwd, ".jj/repo/op_heads/heads")).sort();
  const before = heads();
  assert.equal(before.length, 2);
  const result = await checkoutDiff(cwd, true, () => ({ projectKey: "test", enabled: true }));
  assert.deepEqual(heads(), before);
  assert.equal(result?.source, "jj");
  assert.deepEqual(result.files, []);
  assert.match(result.note!, /multiple operation heads/);
});

test("colocated Git reads the live index and files until an enabled project requests its own recorded patch", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "effort-colocated-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, "repo");
  execFileSync("git", ["init", "-q", workspace]);
  const { mkdirSync, readFileSync } = await import("node:fs");
  mkdirSync(join(workspace, ".jj"));
  const nested = join(workspace, "src");
  mkdirSync(nested);
  writeFileSync(join(nested, "retry.ts"), "retry(400)\n");
  execFileSync("git", ["add", "src"], { cwd: workspace });
  const calls = join(root, "calls");
  writeFileSync(join(root, "jj"), `#!${process.execPath}
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(calls)}, process.cwd()+'\\n');
process.stdout.write(${JSON.stringify(PATCH)});`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = root + ":" + path;
  t.after(() => { process.env.PATH = path; });
  for (const [enabled, recorded] of [[false, false], [false, true], [true, false]] as const) {
    const diff = await checkoutDiff(nested, recorded, () => ({ enabled, projectKey: "test" }));
    assert.equal(diff?.source, "checkout");
    assert.equal(diff.comparison, "empty tree");
    assert.match(diff.files[0]!.patch, /retry\(400\)/);
    assert.equal(existsSync(calls), false);
  }
  const diff = await checkoutDiff(nested, true, () => ({ enabled: true, projectKey: "test" }));
  assert.equal(diff?.source, "jj");
  assert.deepEqual(diff.files, parsePatch(PATCH));
  assert.equal(readFileSync(calls, "utf8"), workspace + "\n");
});

test("actual jj reads a secondary workspace's recorded @ and leaves its unsnapshotted edit alone", async (t) => {
  if (spawnSync("jj", ["--version"]).error) return t.skip("jj is unavailable");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "effort-jj-secondary-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const primary = join(root, "primary"), secondary = join(root, "secondary");
  const config = join(root, "config.toml");
  writeFileSync(config, '[user]\nname = "Fixture"\nemail = "fixture@example.com"\n');
  const env = { ...process.env, JJ_CONFIG: config };
  const jj = (cwd: string, ...args: string[]) => execFileSync("jj", args, { cwd, env, stdio: "pipe" });
  jj(root, "git", "init", "--no-colocate", primary);
  jj(primary, "workspace", "add", secondary);
  writeFileSync(join(primary, "primary.txt"), "primary\n");
  jj(primary, "status");
  writeFileSync(join(secondary, "retry.ts"), "retry(250)\n");
  jj(secondary, "status");
  writeFileSync(join(secondary, "retry.ts"), "retry(400)\n");
  const enabled = () => ({ projectKey: "test", enabled: true });
  const recorded = await checkoutDiff(secondary, true, enabled);
  assert.deepEqual(recorded?.files.map(f => f.path), ["retry.ts"]);
  assert.match(recorded.files[0]!.patch, /retry\(250\)/);
  assert.doesNotMatch(recorded.files[0]!.patch, /400/);
  assert.deepEqual((await checkoutDiff(primary, true, enabled))?.files.map(f => f.path), ["primary.txt"]);
});
