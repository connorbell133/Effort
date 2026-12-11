import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "./args.ts";
import { starter } from "./burst.ts";
import { assemble, checkoutLines } from "./checkouts.ts";
import { loadState } from "./core.ts";
import {
  abandon,
  catchUp,
  checkpoint,
  context,
  forkBrief,
  forkPlan,
  makeFork,
  mergeBack,
  mergeConflicts,
  statusPaths,
  sweepForks,
} from "./forks.ts";

delete process.env.REX_BLOCK;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A repository with one commit, an effort config with state in the temp dir, and worktrees made there too. */
function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "forks-")));
  const repo = join(dir, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  writeFileSync(join(repo, "a.txt"), "one\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "first");
  mkdirSync(join(dir, "state"));
  const cfg = { _path: join(dir, "e.json"), state: join(dir, "state", "state.json"), session: "", name: "t" };
  const conf = { ...starter, worktrees: join(dir, "wt") };
  const ctx = (blocks: any[] = []) => context(cfg, conf, blocks);
  return { dir, repo, cfg, conf, ctx };
}
const commit = (cwd: string, file: string, text: string, msg = "change") => {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", msg);
};

test("a fork starts now from a clean parent, else asks a working writer, else refuses unless forced", () => {
  assert.equal(forkPlan({ dirty: 0, writer: null }), "now");
  assert.equal(forkPlan({ dirty: 2, writer: { state: "working" } }), "ask");
  assert.equal(forkPlan({ dirty: 2, writer: { state: "idle" } }), "refuse");
  assert.equal(forkPlan({ dirty: 2, writer: null }), "refuse");
  assert.equal(forkPlan({ dirty: 2, writer: { state: "idle" }, askWriter: true }), "ask");
  assert.equal(forkPlan({ dirty: 2, writer: null, askWriter: true }), "refuse"); // nobody to ask
  assert.equal(forkPlan({ dirty: 2, writer: { state: "working" }, callerIsWriter: true }), "refuse"); // never waits on itself
  assert.equal(forkPlan({ dirty: 2, writer: { state: "working" }, fromLastCommit: true }), "last-commit");
});

test("status paths: one per record, a rename by its new path", () => {
  assert.deepEqual(statusPaths(" M a.ts\0?? b/c.ts\0R  new.ts\0old.ts\0"), ["a.ts", "b/c.ts", "new.ts"]);
});

test("fork from a clean checkout, then merge back: parent gains the work, fork's worktree and branch go", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "Side Quest", from: repo }, await ctx());
  assert.equal(f.branch, "side-quest");
  assert.equal(f.parent, repo);
  assert.equal(f.base, "main");
  assert.equal(f.base_commit, git(repo, "rev-parse", "HEAD"));
  assert.deepEqual(f.left_out, []);
  assert.ok(existsSync(join(f.path, "a.txt")));
  await assert.rejects(makeFork(cfg, { name: "Side Quest", from: repo }, await ctx()), /already a fork/);

  // checkouts: the fork row says it is a fork Effort made, with its parent and base.
  const rows = (await ctx()).rows;
  const row = rows.find((r) => r.path === f.path)!;
  assert.equal(row.fork, "Side Quest");
  assert.equal(row.by_effort, true);
  assert.equal(row.parent, repo);
  assert.equal(row.base_commit, f.base_commit);

  commit(f.path, "b.txt", "two\n");
  const r = await mergeBack(cfg, "Side Quest", {}, await ctx());
  assert.equal(r.state, "merged");
  assert.deepEqual(r.paths, ["b.txt"]);
  assert.ok(existsSync(join(repo, "b.txt")));
  assert.equal(r.removed, true);
  assert.ok(!existsSync(f.path));
  assert.equal(git(repo, "branch", "--list", "side-quest"), "");
  const st = loadState(cfg);
  assert.equal(st.forks["Side Quest"].merged.into, "main");
  assert.ok(st.forks["Side Quest"].removed);
  // The parent's row lists what merged back into it, for its PR.
  const parent = (await ctx()).rows.find((x) => x.path === repo)!;
  assert.deepEqual(parent.merged_forks.map((m: any) => [m.name, m.files]), [["Side Quest", 1]]);
  assert.match(checkoutLines([parent]).join(""), /1 merged back/);
});

test("uncommitted changes in the parent: refused with the choice, or forked from the last commit with them listed", async () => {
  const { repo, cfg, conf, ctx } = setup();
  writeFileSync(join(repo, "a.txt"), "edited\n");
  writeFileSync(join(repo, "new.txt"), "x\n");
  await assert.rejects(makeFork(cfg, { name: "b", from: repo }, await ctx()), /--from-last-commit.*checkpoint|checkpoint.*--from-last-commit/s);
  const f = await makeFork(cfg, { name: "b", from: repo, fromLastCommit: true }, await ctx());
  assert.deepEqual(f.left_out.sort(), ["a.txt", "new.txt"]);
  assert.equal(readFileSync(join(f.path, "a.txt"), "utf8"), "one\n");
  const brief = forkBrief(conf, f);
  assert.match(brief, /merge-back b/);
  assert.match(brief, /a\.txt/);
});

test("checkpoint commits the caller's checkout as a safe point and records it", async () => {
  const { repo, cfg, ctx } = setup();
  writeFileSync(join(repo, "a.txt"), "edited\n");
  const here = process.cwd();
  process.chdir(repo);
  try {
    const cp = await checkpoint(cfg, "parser half done but builds", await ctx());
    assert.equal(cp.files, 1);
    assert.equal(git(repo, "log", "-1", "--format=%s"), "checkpoint: parser half done but builds");
    assert.equal(loadState(cfg).checkpoints[repo].commit, git(repo, "rev-parse", "HEAD"));
    // A helper there may not commit.
    process.env.REX_BLOCK = "h1";
    const blocks = [
      { id: "w1", name: "writer", role: "agent", cwd: repo, spawn: {} },
      { id: "h1", name: "helper", role: "agent", cwd: repo, spawn: { shared: true } },
    ];
    await assert.rejects(checkpoint(cfg, "x", await ctx(blocks)), /helper/);
  } finally {
    delete process.env.REX_BLOCK;
    process.chdir(here);
  }
});

test("merge-back reports conflicts and changes nothing; --resolve fork moves the merge into the fork", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "c", from: repo }, await ctx());
  commit(f.path, "a.txt", "fork\n");
  commit(repo, "a.txt", "parent\n");
  const head = git(repo, "rev-parse", "HEAD");
  assert.deepEqual(mergeConflicts(repo, "main", "c"), ["a.txt"]);
  const r = await mergeBack(cfg, "c", {}, await ctx());
  assert.equal(r.state, "conflicts");
  assert.deepEqual(r.conflicts, ["a.txt"]);
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
  assert.equal(git(repo, "status", "--porcelain"), "");
  assert.ok(existsSync(f.path));

  const r2 = await mergeBack(cfg, "c", { resolve: "fork" }, await ctx());
  assert.equal(r2.state, "resolving in fork");
  writeFileSync(join(f.path, "a.txt"), "both\n");
  git(f.path, "add", ".");
  git(f.path, "commit", "-qm", "resolved");
  const r3 = await mergeBack(cfg, "c", {}, await ctx());
  assert.equal(r3.state, "merged");
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "both\n");
});

test("catch-up merges what the fork's parent gained and says how far it moved", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "d", from: repo }, await ctx());
  commit(repo, "p.txt", "p\n");
  commit(repo, "q.txt", "q\n");
  const r = await catchUp(cfg, "d", {}, await ctx());
  assert.equal(r.state, "caught up");
  assert.equal(r.base, "main");
  assert.equal(r.behind, 2);
  assert.equal(r.moved, 2);
  assert.ok(existsSync(join(f.path, "q.txt")));
  assert.equal((await catchUp(cfg, "d", {}, await ctx())).state, "up to date");
});

test("abandon removes the worktree, keeps the branch with uncommitted work committed; refuses while a block works there", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "e", from: repo }, await ctx());
  writeFileSync(join(f.path, "wip.txt"), "wip\n");
  const there = [{ id: "x", name: "worker", role: "agent", cwd: f.path, state: "working", spawn: {} }];
  await assert.rejects(abandon(cfg, "e", {}, await ctx(there)), /still works/);
  const r = await abandon(cfg, "e", {}, await ctx());
  assert.equal(r.saved, 1);
  assert.ok(!existsSync(f.path));
  assert.equal(git(repo, "show", "e:wip.txt"), "wip");
  assert.ok(loadState(cfg).forks.e.abandoned);
});

test("merge-back keeps a fork's worktree while a block works there; sweep removes it later", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "g", from: repo }, await ctx());
  commit(f.path, "g.txt", "g\n");
  const there = [{ id: "y", name: "worker", role: "agent", cwd: f.path, state: "idle", spawn: {} }];
  const r = await mergeBack(cfg, "g", {}, await ctx(there));
  assert.equal(r.state, "merged");
  assert.match(r.kept, /worker still works/);
  assert.ok(existsSync(f.path));
  const got: any = {};
  assert.match(sweepForks(cfg, there, true, new Set(), got).join("\n"), /kept fork g/);
  assert.match(sweepForks(cfg, [], true, new Set(), got).join("\n"), /would remove fork g/);
  assert.ok(existsSync(f.path));
  sweepForks(cfg, [], false, new Set(), got);
  assert.ok(!existsSync(f.path));
  assert.equal(git(repo, "branch", "--list", "g"), "");
});

test("a worktree made outside Effort is marked so", () => {
  const rows = assemble({
    trees: new Map([["/r", [{ path: "/r", head: "1", branch: "main" }, { path: "/w", head: "2", branch: "mine" }]]]),
    changes: new Map(),
    blocks: [],
    prs: [],
    repos: new Map(),
    exists: () => true,
  });
  assert.equal(rows[1]!.by_effort, false);
  assert.match(checkoutLines(rows)[1]!, /not made by Effort/);
  assert.doesNotMatch(checkoutLines(rows)[0]!, /not made by Effort/);
});

test("burst --fork: bare is true, --fork=FROM names the checkout", () => {
  assert.equal(parse("burst", ["--fork", "the task"]).fork, true);
  assert.equal(parse("burst", ["the task"]).fork, undefined);
  const a = parse("burst", ["--fork=impl", "--from-last-commit", "the task"]);
  assert.equal(a.fork, "impl");
  assert.equal(a.prompt, "the task");
  assert.equal(a.from_last_commit, true);
});

test("merge-back never merges into a branch the parent switched to since the fork", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "h", from: repo }, await ctx());
  commit(f.path, "h.txt", "h\n");
  git(repo, "switch", "-q", "-c", "other");
  const head = git(repo, "rev-parse", "HEAD");
  await assert.rejects(mergeBack(cfg, "h", {}, await ctx()), /is on other now.*forked from main/);
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
  assert.ok(existsSync(f.path));
  git(repo, "switch", "-q", "main");
  assert.equal((await mergeBack(cfg, "h", {}, await ctx())).state, "merged");
  await assert.rejects(mergeBack(cfg, "h", {}, await ctx()), /already merged back/);
});

test("merge-back with the fork's worktree detached from its branch still records the merge and removes both", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "k", from: repo }, await ctx());
  commit(f.path, "k.txt", "k\n");
  const first = git(f.path, "rev-parse", "HEAD");
  commit(f.path, "late.txt", "late\n");
  // HEAD detached behind the branch's tip: removal must check and delete the branch by its own tip, not HEAD's.
  git(f.path, "checkout", "-q", "--detach", first);
  const r = await mergeBack(cfg, "k", {}, await ctx());
  assert.equal(r.state, "merged");
  assert.ok(existsSync(join(repo, "late.txt")));
  assert.equal(r.removed, true);
  assert.equal(git(repo, "branch", "--list", "k"), "");
  assert.ok(loadState(cfg).forks.k.merged);
});

test("sweep keeps a merged-back fork whose branch moved on, and never stops midway", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "m", from: repo }, await ctx());
  commit(f.path, "m.txt", "m\n");
  const there = [{ id: "y", name: "worker", role: "agent", cwd: f.path, state: "idle", spawn: {} }];
  assert.equal((await mergeBack(cfg, "m", {}, await ctx(there))).state, "merged");
  const merged = git(f.path, "rev-parse", "HEAD");
  commit(f.path, "more.txt", "more\n"); // on branch m, not in main
  git(f.path, "checkout", "-q", "--detach", merged);
  const lines = sweepForks(cfg, [], false, new Set(), {});
  assert.match(lines.join("\n"), /kept fork m.*not merged back/);
  assert.ok(existsSync(f.path));
  assert.notEqual(git(repo, "branch", "--list", "m"), "");
});

test("checkpoint refuses a helper only: a block that is neither writer nor helper may commit", async () => {
  const { repo, cfg, ctx } = setup();
  writeFileSync(join(repo, "a.txt"), "edited\n");
  const here = process.cwd();
  process.chdir(repo);
  process.env.REX_BLOCK = "s1";
  try {
    const blocks = [{ id: "s1", name: "svc", role: "service", cwd: repo, spawn: {} }];
    assert.equal((await checkpoint(cfg, "safe", await ctx(blocks))).files, 1);
  } finally {
    delete process.env.REX_BLOCK;
    process.chdir(here);
  }
});
