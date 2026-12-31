import "./fixtures/scratchHome.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { parse } from "./args.ts";
import { starter } from "./burst.ts";
import { assemble, checkoutLines } from "./checkouts.ts";
import { acquireLock, loadState, updateState } from "./core.ts";
import { checkoutIdentity } from "../shared/checkoutActions.ts";
import type { Checkout } from "../shared/effort.ts";
import { jj, jjChangePaths, revision } from "./jjCheckouts.ts";
import {
  abandon,
  baseOf,
  catchUp,
  checkpoint,
  context,
  forkBrief,
  forkLines,
  ignoredNote,
  forkPlan,
  makeFork,
  mergeBack,
  mergeConflicts,
  statusPaths,
  sweepForks,
  undoFork,
} from "./forks.ts";

delete process.env.REX_BLOCK;
/** No other effort and no other Rex session: what lies outside the effort under test. */
const nobodyElse = { claims: () => [], blocks: () => [] };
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
  const conf: any = { ...starter, worktrees: join(dir, "wt") };
  const ctx = (blocks: any[] = []) => context(cfg, conf, blocks, nobodyElse);
  return { dir, repo, cfg, conf, ctx };
}
const commit = (cwd: string, file: string, text: string, msg = "change") => {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", msg);
};

test("fork placement and attribution use the supplied caller", async (t) => {
  const { dir, repo, cfg, ctx } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const caller = { cwd: repo, block: "block:caller", actor: "app" };
  const implicit = await makeFork(cfg, { name: "implicit", caller, bootstrap: null }, await ctx());
  assert.equal(implicit.parent, repo);
  assert.equal(implicit.by, caller.block);
  const explicit = await makeFork(cfg, { name: "explicit", from: "./repo", caller: { ...caller, cwd: dir }, bootstrap: null }, await ctx());
  assert.equal(explicit.parent, repo);
  const actions = readFileSync(join(dir, "state/actions.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(actions.at(-1).by, caller.block);
});

test("one effort cannot create the same fork name in two repositories at once", async (t) => {
  const { dir, repo, cfg, ctx } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const other = join(dir, "other");
  git(dir, "clone", "-q", repo, other);
  const [first, second] = await Promise.all([ctx(), ctx()]);
  const results = await Promise.allSettled([
    makeFork(cfg, { name: "shared-name", from: repo, bootstrap: null }, first),
    makeFork(cfg, { name: "shared-name", from: other, bootstrap: null }, second),
  ]);
  const winner = results.find(result => result.status === "fulfilled");
  const refusal = results.find(result => result.status === "rejected");
  assert.ok(winner && refusal);
  assert.match(String(refusal.reason), /already a fork named shared-name/);
  assert.equal(loadState(cfg).forks["shared-name"].path, winner.value.path);
  assert.ok(existsSync(winner.value.path));
  const rejectedRepo = winner.value.main === repo ? other : repo;
  assert.equal(git(rejectedRepo, "branch", "--list", "shared-name"), "");
});

test("Jujutsu checkouts list, fork, checkpoint, catch up, squash back and forget with a recoverable bookmark", {
  skip: spawnSync("jj", ["--no-integrate-operation", "version"]).status !== 0,
}, async () => {
  const { dir, cfg, ctx } = setup();
  const old = process.cwd();
  const config = process.env.JJ_CONFIG;
  try {
    const repo = join(dir, "native");
    const settings = join(dir, "jj.toml");
    writeFileSync(settings, '[user]\nname = "Test"\nemail = "test@example.com"\n');
    process.env.JJ_CONFIG = settings;
    jj(dir, "git", "init", "--no-colocate", repo);
    process.chdir(repo);
    writeFileSync(join(repo, "base.txt"), "base\n");
    const point = await checkpoint(cfg, "start", await ctx());
    assert.equal(point.backend, "jj");
    assert.equal(jj(repo, "file", "show", "-r", point.commit, "base.txt"), "base");

    const f = await makeFork(cfg, { name: "side", from: repo }, await ctx());
    assert.equal(f.backend, "jj");
    const row = (await ctx()).rows.find((r) => r.path === f.path);
    assert.deepEqual([row?.kind, row?.parent, row?.fork], ["jj", repo, "side"]);
    writeFileSync(join(f.path, "from-fork.txt"), "fork\n");
    revision(f.path); // Record the fork's edit before the parent advances.
    writeFileSync(join(repo, "from-parent.txt"), "parent\n");
    await checkpoint(cfg, "more parent work", await ctx());
    assert.equal((await catchUp(cfg, f.path, {}, await ctx())).backend, "jj");
    assert.equal(readFileSync(join(f.path, "from-parent.txt"), "utf8"), "parent\n");
    const child = await makeFork(cfg, { name: "child", from: f.path }, await ctx());
    writeFileSync(join(child.path, "child.txt"), "child work\n");
    revision(child.path);
    const merged = await mergeBack(cfg, "side", {}, await ctx());
    assert.equal(merged.state, "merged");
    assert.equal(readFileSync(join(repo, "from-fork.txt"), "utf8"), "fork\n");

    const extra = await makeFork(cfg, { name: "recoverable", from: repo }, await ctx());
    writeFileSync(join(extra.path, "unsquashed.txt"), "keep me\n");
    const left = await abandon(cfg, "recoverable", {}, await ctx());
    assert.equal(left.backend, "jj");
    assert.equal(revision(repo, left.branch), left.commit);
    assert.equal(jj(repo, "file", "show", "-r", left.branch, "unsquashed.txt"), "keep me");
    assert.equal((await ctx()).rows.some((r) => r.path === extra.path), false);
    assert.equal(existsSync(extra.path), false);
    assert.equal(readFileSync(join(left.recoveryPath, "unsquashed.txt"), "utf8"), "keep me\n");

    jj(f.path, "workspace", "update-stale");
    writeFileSync(join(f.path, ".gitignore"), "*.local\n");
    writeFileSync(join(f.path, "ignored.local"), "private config\n");
    writeFileSync(join(f.path, "after-merge.txt"), "still here\n");
    const operation = () => jj(repo, "--ignore-working-copy", "op", "log", "-n", "1", "--no-graph", "-T", "id");
    const beforeDry = operation();
    assert.match(sweepForks(cfg, [], true, new Set(), {}).join("\n"), /would archive fork side/);
    assert.equal(operation(), beforeDry);
    assert.ok(existsSync(f.path));
    assert.match(sweepForks(cfg, [{ cwd: f.path, name: "busy" }], false, new Set(), {}).join("\n"), /busy still works/);
    const swept = {};
    assert.match(sweepForks(cfg, [], false, new Set(), swept).join("\n"), /forgot fork side/);
    const saved = loadState(cfg).forks.side.abandoned;
    assert.equal(existsSync(f.path), false);
    assert.equal(readFileSync(join(saved.recoveryPath, "after-merge.txt"), "utf8"), "still here\n");
    assert.equal(jj(repo, "file", "show", "-r", saved.branch, "after-merge.txt"), "still here");
    assert.equal(readFileSync(join(saved.recoveryPath, "ignored.local"), "utf8"), "private config\n");

    const adopted = loadState(cfg).forks.child;
    assert.equal(adopted.parent, repo);
    assert.equal(adopted.base, "default@");
    assert.equal(adopted.base_commit, child.base_commit);
    writeFileSync(join(repo, "after-archive.txt"), "new parent work\n");
    await checkpoint(cfg, "after archive", await ctx());
    assert.equal((await catchUp(cfg, child.path, {}, await ctx())).state, "caught up");
    assert.equal(readFileSync(join(child.path, "after-archive.txt"), "utf8"), "new parent work\n");
    const childMerge = await mergeBack(cfg, "child", {}, await ctx());
    assert.equal(childMerge.state, "merged");
    assert.deepEqual(childMerge.paths, ["child.txt"]);
    assert.equal(readFileSync(join(repo, "child.txt"), "utf8"), "child work\n");

    const orphan = join(dir, "manual workspace");
    jj(repo, "workspace", "add", "--name", "manual", orphan);
    writeFileSync(join(orphan, "orphan.txt"), "orphan work\n");
    assert.equal((await ctx()).rows.find((r) => r.path === orphan)?.orphan, true);
    const orphaned = await abandon(cfg, orphan, {}, await ctx());
    assert.equal(jj(repo, "file", "show", "-r", orphaned.branch, "orphan.txt"), "orphan work");

    const conflicting = await makeFork(cfg, { name: "conflict", base: point.commit }, await ctx());
    writeFileSync(join(conflicting.path, "base.txt"), "fork edit\n");
    writeFileSync(join(repo, "base.txt"), "parent edit\n");
    const parentBefore = revision(repo);
    const conflict = await mergeBack(cfg, "conflict", {}, await ctx());
    assert.equal(conflict.state, "conflicts");
    assert.equal(revision(repo), parentBefore);
    assert.equal(readFileSync(join(repo, "base.txt"), "utf8"), "parent edit\n");
    assert.equal(readFileSync(join(conflicting.path, "base.txt"), "utf8"), "fork edit\n");
  } finally {
    process.chdir(old);
    if (config === undefined) delete process.env.JJ_CONFIG;
    else process.env.JJ_CONFIG = config;
    rmSync(dir, { recursive: true, force: true });
  }
});

const nativeJj = { skip: spawnSync("jj", ["--no-integrate-operation", "version"]).status !== 0 };

function setupNative(t: import("node:test").TestContext) {
  const fixture = setup();
  const cwd = process.cwd(), config = process.env.JJ_CONFIG;
  t.after(() => {
    process.chdir(cwd);
    if (config === undefined) delete process.env.JJ_CONFIG;
    else process.env.JJ_CONFIG = config;
    rmSync(fixture.dir, { recursive: true, force: true });
  });
  const repo = join(fixture.dir, "native"), settings = join(fixture.dir, "jj.toml");
  writeFileSync(settings, '[user]\nname = "Test"\nemail = "test@example.com"\n');
  process.env.JJ_CONFIG = settings;
  jj(fixture.dir, "git", "init", "--no-colocate", repo);
  process.chdir(repo);
  return { ...fixture, repo };
}

test("Jujutsu recovery keeps bookmarked work in scope for catch-up and merge-back", nativeJj, async (t) => {
  const { cfg, ctx, repo } = setupNative(t);
  writeFileSync(join(repo, "base"), "base");
  await checkpoint(cfg, "base", await ctx());
  const original = await makeFork(cfg, { name: "original", from: repo, bootstrap: null }, await ctx());
  writeFileSync(join(original.path, "recovered"), "existing fork work");
  revision(original.path);
  writeFileSync(join(repo, "parent-one"), "first update");
  await checkpoint(cfg, "first update", await ctx());
  assert.equal((await catchUp(cfg, original.path, {}, await ctx())).state, "caught up");
  const kept = await abandon(cfg, "original", {}, await ctx());
  writeFileSync(join(repo, "parent-two"), "second update");
  await checkpoint(cfg, "second update", await ctx());

  const bookmark = revision(repo, kept.branch);
  const restored = await makeFork(cfg, { name: "restored", base: kept.branch, bootstrap: null }, await ctx());
  assert.equal(restored.base_commit, bookmark);
  assert.equal((await catchUp(cfg, restored.path, {}, await ctx())).state, "caught up");
  assert.equal(readFileSync(join(restored.path, "parent-two"), "utf8"), "second update");
  assert.equal(readFileSync(join(restored.path, "recovered"), "utf8"), "existing fork work");
  assert.equal((await mergeBack(cfg, "restored", {}, await ctx())).state, "merged");
  assert.equal(readFileSync(join(repo, "recovered"), "utf8"), "existing fork work");
});

test("Jujutsu forks bootstrap their workspace and retain the result", nativeJj, async (t) => {
  const { cfg, ctx, repo } = setupNative(t);
  writeFileSync(join(repo, ".gitignore"), ".env\n");
  await checkpoint(cfg, "ignore configuration", await ctx());
  writeFileSync(join(repo, ".env"), "configuration");
  const f = await makeFork(cfg, {
    name: "boot", from: repo, bootstrap: { copy: [".env"], setup: "cat .env > setup.log" },
  }, await ctx());
  assert.equal(readFileSync(join(f.path, ".env"), "utf8"), "configuration");
  assert.equal(readFileSync(join(f.path, "setup.log"), "utf8"), "configuration");
  assert.deepEqual([f.bootstrap.source, f.bootstrap.copied, f.bootstrap.passed], [repo, [".env"], true]);
  assert.deepEqual(loadState(cfg).forks.boot.bootstrap, f.bootstrap);
  const failed = await makeFork(cfg, {
    name: "setup-failed", from: repo, bootstrap: { setup: "exit 7" },
  }, await ctx());
  assert.deepEqual([failed.bootstrap.passed, failed.bootstrap.code], [false, 7]);
  assert.equal(loadState(cfg).forks["setup-failed"].path, failed.path);
  const disabled = await makeFork(cfg, { name: "plain", from: repo, bootstrap: null }, await ctx());
  assert.equal(disabled.bootstrap, undefined);
  assert.equal(existsSync(join(disabled.path, ".env")), false);
});

test("a cancelled Jujutsu fork stops its setup before releasing the checkout", nativeJj, async (t) => {
  const { dir, cfg, conf, repo } = setupNative(t);
  const checkout = join(conf.worktrees, "native-stopping");
  const pidFile = join(dir, "setup.pid");
  const runtime = new URL("./checkoutRuntime.ts", import.meta.url).href;
  const env = { ...process.env, REX_EFFORT_STATE: dir };
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { claimCheckout } from ${JSON.stringify(runtime)};
    import { context, makeFork } from ${JSON.stringify(new URL("./forks.ts", import.meta.url).href)};
    const cfg = ${JSON.stringify(cfg)};
    let release;
    try {
      await makeFork(cfg, {
        name: "stopping", from: ${JSON.stringify(repo)},
        bootstrap: { setup: ${JSON.stringify("echo $$ > " + JSON.stringify(pidFile) + "; sleep 300")} },
        claimDestination: async path => { release = await claimCheckout(path); },
      }, await context(cfg, ${JSON.stringify(conf)}, [], { claims: () => [], blocks: () => [] }));
    } finally { release?.(); }
  `], { env, stdio: ["ignore", "ignore", "inherit"] });
  const exited = once(child, "close");
  const probe = () => promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
    import { claimCheckout } from ${JSON.stringify(runtime)};
    const release = await claimCheckout(${JSON.stringify(checkout)});
    release();
  `], { env, timeout: 5000 });
  let setupPid = 0;
  try {
    for (let i = 0; !setupPid && i < 100 && child.exitCode == null && child.signalCode == null; i++) {
      if (existsSync(pidFile)) setupPid = Number(readFileSync(pidFile, "utf8"));
      if (!setupPid) await delay(20);
    }
    assert.ok(setupPid > 1, "the workspace setup started");
    await assert.rejects(probe(), /Another launch is preparing/);
    child.kill("SIGTERM");
    assert.deepEqual(await exited, [null, "SIGTERM"]);
    assert.throws(() => process.kill(setupPid, 0), { code: "ESRCH" });
    assert.doesNotMatch(jj(repo, "workspace", "list"), /^stopping:/m);
    assert.equal(loadState(cfg).forks?.stopping, undefined);
    await probe();
  } finally {
    child.kill("SIGTERM");
    await exited;
    if (setupPid > 1) {
      try { process.kill(-setupPid, "SIGKILL"); }
      catch { /* The fixture setup already ended. */ }
    }
  }
});

test("Jujutsu checkpoint keeps other areas in the working copy and treats changed paths literally", nativeJj, async (t) => {
  const { cfg, ctx, repo } = setupNative(t);
  mkdirSync(join(repo, "src"));
  mkdirSync(join(repo, "docs"));
  const owned = 'src/name * | "quote"\nfile\b';
  const unowned = "docs/notes";
  writeFileSync(join(repo, owned), "before");
  writeFileSync(join(repo, unowned), "before");
  const base = await checkpoint(cfg, "base", await ctx());
  const members = {
    W: { name: "writer", role: "writer", owns: ["src"] },
    D: { name: "docs", role: "writer", owns: ["docs"] },
  };
  updateState(cfg, (st) => { st.checkout_policy = { [repo]: members }; });
  const blocks = Object.entries(members).map(([id, member]) => ({ id, name: member.name, role: "agent", cwd: repo, top: repo, state: "idle", spawn: {} }));
  writeFileSync(join(repo, owned), "writer's edit");
  writeFileSync(join(repo, unowned), "other writer's edit");
  const cp = await asBlock("W", repo, async () => checkpoint(cfg, "src is safe", await ctx(blocks)));
  assert.equal(cp.files, 1);
  assert.deepEqual(cp.left, [unowned]);
  assert.notEqual(cp.commit, base.commit);
  assert.deepEqual(jjChangePaths(repo, cp.commit), [owned]);
  const remaining = revision(repo);
  assert.deepEqual(jjChangePaths(repo, remaining), [unowned]);
  const again = await asBlock("W", repo, async () => checkpoint(cfg, "again", await ctx(blocks)));
  assert.deepEqual([again.files, again.commit, again.left], [0, null, [unowned]]);
  assert.equal(revision(repo), remaining);
});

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

test("merge-back checks the selected checkout again after waiting for the repository lock", async (t) => {
  const { dir, repo, cfg, ctx } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fork = await makeFork(cfg, { name: "waiting", from: repo }, await ctx());
  commit(fork.path, "fork.txt", "selected\n");
  const originalHead = git(repo, "rev-parse", "HEAD");
  const presented = await ctx();
  const expected = checkoutIdentity(presented.rows.find(row => row.path === fork.path) as Checkout);
  const key = createHash("sha1").update(repo).digest("hex").slice(0, 12);
  let release = await acquireLock(join(dirname(cfg.state), `merge-${key}.lock`));
  try {
    const pending = mergeBack(cfg, fork.name, { expectedPath: fork.path, expected }, presented);
    commit(fork.path, "fork.txt", "new tip, same branch and path\n");
    release?.();
    release = null;
    await assert.rejects(pending, /changed since the Board showed it/);
    assert.equal(git(repo, "rev-parse", "HEAD"), originalHead);
    assert.ok(existsSync(fork.path));
  } finally {
    release?.();
  }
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

test("checkpoint refuses while a merge is half done, so conflict markers never pass as a merged fork", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "c", from: repo }, await ctx());
  commit(f.path, "a.txt", "fork\n");
  commit(repo, "a.txt", "parent\n");
  assert.equal((await mergeBack(cfg, "c", { resolve: "parent" }, await ctx())).state, "resolving in parent");
  const head = git(repo, "rev-parse", "HEAD");
  const here = process.cwd();
  process.chdir(repo);
  try {
    await assert.rejects(checkpoint(cfg, "mid merge", await ctx()), /merge is in progress/);
    // Staged but still merging: also refused, the merge is concluded by its own commit.
    writeFileSync(join(repo, "a.txt"), "both\n");
    git(repo, "add", "a.txt");
    await assert.rejects(checkpoint(cfg, "mid merge", await ctx()), /merge is in progress/);
  } finally {
    process.chdir(here);
  }
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
  // abandon of a fork mid-merge refuses too: it would commit the markers to the branch it keeps.
  const g = await makeFork(cfg, { name: "g2", from: repo, fromLastCommit: true }, await ctx());
  commit(g.path, "a.txt", "g\n");
  git(repo, "commit", "-qm", "resolved");
  commit(repo, "a.txt", "parent again\n");
  assert.equal((await mergeBack(cfg, "g2", { resolve: "fork" }, await ctx())).state, "resolving in fork");
  await assert.rejects(abandon(cfg, "g2", {}, await ctx()), /merge is in progress/);
});

test("--resolve parent: the parent's writer resolves and commits, then merge-back records every path the fork brought", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "p", from: repo }, await ctx());
  commit(f.path, "a.txt", "fork\n");
  commit(f.path, "new.txt", "new\n");
  commit(repo, "a.txt", "parent\n");
  const r = await mergeBack(cfg, "p", { resolve: "parent" }, await ctx());
  assert.equal(r.state, "resolving in parent");
  assert.ok(loadState(cfg).forks.p.merging);
  writeFileSync(join(repo, "a.txt"), "both\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "resolved");
  const r2 = await mergeBack(cfg, "p", {}, await ctx());
  assert.equal(r2.state, "merged");
  assert.deepEqual(r2.paths.sort(), ["a.txt", "new.txt"]);
  assert.equal(loadState(cfg).forks.p.merging, undefined);
});

test("merge-back refuses when the parent has uncommitted changes to a file the fork changed, and changes nothing", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "q", from: repo }, await ctx());
  commit(f.path, "a.txt", "fork\n");
  writeFileSync(join(repo, "a.txt"), "dirty\n");
  const head = git(repo, "rev-parse", "HEAD");
  await assert.rejects(mergeBack(cfg, "q", {}, await ctx()), /uncommitted changes to files q changed \(a\.txt\)/);
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "dirty\n");
  assert.ok(existsSync(f.path));
});

test("a merge Git stops for a reason merge-tree did not foresee (a hook) is aborted and nothing changes", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "r", from: repo }, await ctx());
  commit(f.path, "r.txt", "r\n");
  commit(repo, "p.txt", "p\n");
  const hook = join(repo, ".git", "hooks", "pre-merge-commit");
  writeFileSync(hook, "#!/bin/sh\nexit 1\n");
  chmodSync(hook, 0o755);
  const head = git(repo, "rev-parse", "HEAD");
  await assert.rejects(mergeBack(cfg, "r", {}, await ctx()), /stopped.*aborted and nothing changed/);
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
  assert.equal(git(repo, "status", "--porcelain"), "");
  assert.ok(existsSync(f.path));
});

test("--ask-writer: the fork waits for the writer's checkpoint and starts from it", async () => {
  const { dir, repo, cfg, ctx } = setup();
  // A stand-in rex on PATH: records what would be typed to the writer, never reaches a real Rex.
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "rex"), `#!/bin/sh\necho "$@" >> ${join(dir, "sent")}\n`);
  chmodSync(join(bin, "rex"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = bin + ":" + path;
  writeFileSync(join(repo, "a.txt"), "half\n");
  const here = process.cwd();
  const blocks = [{ id: "w1", name: "writer", role: "agent", cwd: repo, state: "working", spawn: {} }];
  const ctxNow = await ctx(blocks);
  const timer = setTimeout(() => {
    process.chdir(repo);
    checkpoint(cfg, "half done", ctxNow).finally(() => process.chdir(here));
  }, 30);
  try {
    const f = await makeFork(cfg, { name: "w", from: repo, pollMs: 10 }, ctxNow);
    assert.equal(f.how, "checkpoint");
    assert.equal(f.base_commit, loadState(cfg).checkpoints[repo].commit);
    assert.equal(readFileSync(join(f.path, "a.txt"), "utf8"), "half\n");
    assert.deepEqual(f.left_out, []);
    assert.match(readFileSync(join(dir, "sent"), "utf8"), /-b w1/);
  } finally {
    clearTimeout(timer);
    process.env.PATH = path;
    process.chdir(here);
  }
});

test("catch-up of a burst made from HEAD follows the branch its parent checkout was on, not origin's default", async () => {
  const { dir, repo } = setup();
  const clone = join(dir, "clone");
  git(dir, "clone", "-q", repo, clone);
  commit(repo, "main-only.txt", "m\n"); // on origin/main, not on effort-x
  git(clone, "fetch", "-q");
  git(clone, "switch", "-q", "-c", "effort-x");
  const wt = join(dir, "wt-burst");
  git(clone, "worktree", "add", "-q", "-b", "agent", wt, "HEAD");
  const spawned = { b1: { dir: realpathSync(wt), base: "HEAD", base_commit: git(clone, "rev-parse", "HEAD"), parent_checkout: clone } };
  assert.equal(baseOf(realpathSync(wt), {}, spawned)?.ref, "effort-x");
});

test("merge-back again after a merge that kept the worktree removes it and keeps the merge record", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "g", from: repo }, await ctx());
  commit(f.path, "g.txt", "g\n");
  const there = [{ id: "y", name: "worker", role: "agent", cwd: f.path, state: "idle", spawn: {} }];
  assert.match((await mergeBack(cfg, "g", {}, await ctx(there))).kept, /worker still works/);
  const first = loadState(cfg).forks.g.merged;
  commit(repo, "later.txt", "later\n");
  const r = await mergeBack(cfg, "g", {}, await ctx());
  assert.equal(r.state, "merged");
  assert.equal(r.removed, true);
  assert.ok(!existsSync(f.path));
  assert.deepEqual(r.paths, ["g.txt"]);
  assert.deepEqual(r.told, []);
  const again = loadState(cfg).forks.g;
  assert.deepEqual({ ...again.merged }, first);
  assert.ok(again.removed);
});

test("work brought back from an abandoned fork forks with the old parent and merges back into it", async () => {
  const { dir, repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "e", from: repo }, await ctx());
  commit(f.path, "e.txt", "e\n");
  await abandon(cfg, "e", {}, await ctx());
  const here = process.cwd();
  process.chdir(repo);
  try {
    const f2 = await makeFork(cfg, { name: "e2", base: "e" }, await ctx());
    assert.equal(f2.parent, repo);
    assert.equal(f2.base, "main");
    assert.ok(existsSync(join(f2.path, "e.txt")));
    const r = await mergeBack(cfg, "e2", {}, await ctx());
    assert.equal(r.state, "merged");
    assert.ok(existsSync(join(repo, "e.txt")));
  } finally {
    process.chdir(here);
  }
  // A branch of the same name in another repository is not that fork's work: no parent from it.
  const other = join(dir, "other");
  mkdirSync(other);
  git(other, "init", "-q", "-b", "trunk");
  git(other, "config", "user.email", "t@example.com"); // its own identity, as setup() gives repo: CI has no global one
  git(other, "config", "user.name", "T");
  commit(other, "o.txt", "o\n");
  git(other, "branch", "e");
  process.chdir(other);
  try {
    const f3 = await makeFork(cfg, { name: "e3", base: "e" }, await ctx());
    assert.equal(f3.parent, null);
    assert.equal(f3.base, "e");
    // Nor is a checkout of another repository that happens to be on a branch of that name.
    git(other, "branch", "main");
    const f4 = await makeFork(cfg, { name: "e4", base: "main" }, await ctx([{ id: "a", name: "lead", role: "orchestrator", cwd: repo, state: "idle", spawn: {} }]));
    assert.equal(f4.parent, null);
  } finally {
    process.chdir(here);
  }
});

test("abandon and merge-back name the ignored files git deletes with the worktree", async () => {
  const { repo, cfg, ctx } = setup();
  writeFileSync(join(repo, ".gitignore"), ".env.local\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "ignore");
  const f = await makeFork(cfg, { name: "i", from: repo }, await ctx());
  writeFileSync(join(f.path, ".env.local"), "SECRET=1\n");
  assert.deepEqual((await abandon(cfg, "i", {}, await ctx())).ignored, [".env.local"]);
  const g = await makeFork(cfg, { name: "j", from: repo }, await ctx());
  commit(g.path, "j.txt", "j\n");
  writeFileSync(join(g.path, ".env.local"), "SECRET=1\n");
  const r = await mergeBack(cfg, "j", {}, await ctx());
  assert.equal(r.removed, true);
  assert.deepEqual(r.ignored, [".env.local"]);
});

test("a fork gets the project's checkout bootstrap, like a burst's new worktree; a bootstrap that fails leaves no fork", async () => {
  const { repo, cfg, ctx } = setup();
  commit(repo, ".gitignore", ".env\nsetup.log\n", "ignore");
  writeFileSync(join(repo, ".env"), "KEY=1\n");
  const f = await makeFork(cfg, { name: "boot", from: repo, bootstrap: { copy: [".env"], setup: "echo ran > setup.log" } }, await ctx());
  assert.equal(readFileSync(join(f.path, ".env"), "utf8"), "KEY=1\n");
  assert.equal(readFileSync(join(f.path, "setup.log"), "utf8"), "ran\n");
  assert.deepEqual([f.bootstrap.copied, f.bootstrap.passed, f.bootstrap.source], [[".env"], true, repo]);
  assert.equal(loadState(cfg).forks.boot.bootstrap.setup, "echo ran > setup.log");
  assert.match(forkLines(f).at(-1)!, /^bootstrap: copied \.env from .*; setup `echo ran > setup\.log` passed$/);
  // Merging it back removes the worktree and names the ignored files that go with it, the copies included.
  commit(f.path, "b.txt", "two\n");
  const r = await mergeBack(cfg, "boot", {}, await ctx());
  assert.equal(r.removed, true);
  assert.deepEqual(r.ignored.sort(), [".env", "setup.log"]);
  // No bootstrap configured: nothing is copied and nothing recorded.
  const plain = await makeFork(cfg, { name: "plain", from: repo, bootstrap: null }, await ctx());
  assert.equal(existsSync(join(plain.path, ".env")), false);
  assert.equal(plain.bootstrap, undefined);
});

const asBlock = async <T>(id: string, cwd: string, fn: () => Promise<T>): Promise<T> => {
  const here = process.cwd();
  process.chdir(cwd);
  process.env.REX_BLOCK = id;
  try {
    return await fn();
  } finally {
    delete process.env.REX_BLOCK;
    process.chdir(here);
  }
};
/** Two writers share `repo` by area (src, docs) with a helper, under the real guard. */
async function shared(s: ReturnType<typeof setup>) {
  const { installGuard } = await import("./ownership.ts");
  const { updateState } = await import("./core.ts");
  mkdirSync(join(s.repo, "src"));
  mkdirSync(join(s.repo, "docs"));
  commit(s.repo, "src/a", "1");
  commit(s.repo, "docs/b", "1");
  const members = {
    W: { name: "w", role: "writer" as const, owns: ["src"] },
    D: { name: "d", role: "writer" as const, owns: ["docs"] },
    H: { name: "h", role: "helper" as const, owns: [] },
  };
  updateState(s.cfg, (st: any) => void (st.checkout_policy = { [s.repo]: members }));
  installGuard({ stateDir: join(s.dir, "state"), checkout: s.repo, effort: "t", state: s.cfg.state, texts: s.conf.texts, members });
  return Object.entries(members).map(([id, m]) => ({ id, name: m.name, role: "agent", cwd: s.repo, top: s.repo, state: "idle", spawn: {} }));
}

test("checkpoint by the writer of one area of a shared checkout commits its area only, under the guard", async () => {
  const s = setup();
  const blocks = await shared(s);
  writeFileSync(join(s.repo, "src/a"), "mine");
  writeFileSync(join(s.repo, "src/new"), "mine too");
  writeFileSync(join(s.repo, "docs/b"), "theirs");
  const cp = await asBlock("W", s.repo, async () => checkpoint(s.cfg, "src is safe", await s.ctx(blocks)));
  assert.equal(cp.files, 2);
  assert.deepEqual(cp.left, ["docs/b"]);
  assert.deepEqual(git(s.repo, "show", "--name-only", "--format=", "HEAD").split("\n").sort(), ["src/a", "src/new"]);
  assert.equal(git(s.repo, "status", "--porcelain"), "M docs/b", "the other writer's change is left, unstaged");
  // Nothing of its own to commit: no commit, and the other area is still not touched.
  const again = await asBlock("W", s.repo, async () => checkpoint(s.cfg, "again", await s.ctx(blocks)));
  assert.deepEqual([again.files, again.commit], [0, cp.commit]);
  await assert.rejects(asBlock("H", s.repo, async () => checkpoint(s.cfg, "x", await s.ctx(blocks))), /you are a helper/);
});

test("merge-back into a shared parent: refused for its helper before anything changes, done for a writer and for the orchestrator", async () => {
  const s = setup();
  const blocks = await shared(s);
  const f = await makeFork(s.cfg, { name: "side", from: s.repo, bootstrap: null }, await s.ctx(blocks));
  commit(f.path, "docs/c", "from the fork");
  const head = git(s.repo, "rev-parse", "HEAD");
  await assert.rejects(asBlock("H", s.repo, async () => mergeBack(s.cfg, "side", {}, await s.ctx(blocks))), /you are a helper in .*repo: only its writer w merges side back there\. Nothing was changed/);
  assert.equal(git(s.repo, "rev-parse", "HEAD"), head);
  assert.equal(existsSync(f.path), true);
  // A writer there merges it, whatever area the fork's files are in: the guard only reports a merge.
  const r = await asBlock("W", s.repo, async () => mergeBack(s.cfg, "side", {}, await s.ctx(blocks)));
  assert.deepEqual([r.state, r.paths, r.removed], ["merged", ["docs/c"], true]);
  // The orchestrator, no member of the checkout, merges a second fork.
  const g = await makeFork(s.cfg, { name: "two", from: s.repo, bootstrap: null }, await s.ctx(blocks));
  commit(g.path, "src/d", "more");
  assert.equal((await asBlock("O", s.repo, async () => mergeBack(s.cfg, "two", {}, await s.ctx(blocks)))).state, "merged");
});

test("catch-up in a shared checkout: its writer catches it up under the guard, its helper is refused", async () => {
  const s = setup();
  const f = await makeFork(s.cfg, { name: "cu", from: s.repo, bootstrap: null }, await s.ctx());
  const { installGuard } = await import("./ownership.ts");
  const { updateState } = await import("./core.ts");
  const members = { W: { name: "w", role: "writer" as const, owns: ["src"] }, H: { name: "h", role: "helper" as const, owns: [] } };
  updateState(s.cfg, (st: any) => void (st.checkout_policy = { [f.path]: members }));
  installGuard({ stateDir: join(s.dir, "state"), checkout: f.path, effort: "t", state: s.cfg.state, texts: s.conf.texts, members });
  const blocks = Object.entries(members).map(([id, m]) => ({ id, name: m.name, role: "agent", cwd: f.path, top: f.path, state: "idle", spawn: {} }));
  commit(s.repo, "b.txt", "parent moved\n");
  await assert.rejects(asBlock("H", f.path, async () => catchUp(s.cfg, undefined, {}, await s.ctx(blocks))), /you are a helper/);
  const r = await asBlock("W", f.path, async () => catchUp(s.cfg, undefined, {}, await s.ctx(blocks)));
  assert.equal(readFileSync(join(f.path, "b.txt"), "utf8"), "parent moved\n", JSON.stringify(r));
});

test("abandon saves everyone's work whoever asks, and never removes a pinned checkout", async () => {
  const s = setup();
  const f = await makeFork(s.cfg, { name: "ab", from: s.repo, bootstrap: null }, await s.ctx());
  const { installGuard } = await import("./ownership.ts");
  const members = { W: { name: "w", role: "writer" as const, owns: [] }, H: { name: "h", role: "helper" as const, owns: [] } };
  installGuard({ stateDir: join(s.dir, "state"), checkout: f.path, effort: "t", state: s.cfg.state, texts: s.conf.texts, members });
  writeFileSync(join(f.path, "wip.txt"), "wip\n");
  // A pinned checkout stays where it is.
  const pinned = { ...s.conf, checkout_policy: { ...s.conf.checkout_policy, pinned: [f.path] } };
  const { context } = await import("./forks.ts");
  await assert.rejects(abandon(s.cfg, "ab", {}, await context(s.cfg, pinned, [], nobodyElse)), /is a pinned checkout: it is never removed/);
  assert.equal(existsSync(f.path), true);
  // Asked by a block that is only a helper there: the commit that saves the work is upkeep, not the helper's own.
  const r = await asBlock("H", s.repo, async () => abandon(s.cfg, "ab", {}, await s.ctx()));
  assert.equal(r.saved, 1);
  assert.equal(git(s.repo, "show", "ab:wip.txt"), "wip");
  assert.equal(existsSync(f.path), false);
});

test("a removal names the ignored files that go with the worktree, the same way everywhere", () => {
  assert.equal(ignoredNote([]), "");
  assert.equal(ignoredNote([".env", "node_modules/"]), "; ignored files go with it: .env, node_modules/");
});

test("merge-backs of several forks into one parent at once all land, one after the other", async () => {
  const { repo, cfg, conf, ctx } = setup();
  const names = ["f1", "f2", "f3", "f4", "f5", "f6"];
  for (const n of names) commit((await makeFork(cfg, { name: n, from: repo }, await ctx())).path, n + ".txt", n + "\n");
  const forks = new URL("./forks.ts", import.meta.url).href;
  const program = `import {context,mergeBack} from ${JSON.stringify(forks)}; const [cfg,conf]=${JSON.stringify([cfg, conf])};
    await mergeBack(cfg,process.argv[1],{},await context(cfg,conf,[],{ claims: () => [], blocks: () => [] }));`;
  const env = { ...process.env, REX_BLOCK: "" };
  const done = await Promise.allSettled(names.map((n) => promisify(execFile)(process.execPath, ["--input-type=module", "-e", program, n], { env })));
  assert.deepEqual(done.map((d) => (d.status === "rejected" ? String(d.reason.stderr).slice(0, 300) : "")), names.map(() => ""));
  assert.equal(git(repo, "status", "--porcelain"), "");
  for (const n of names) assert.equal(git(repo, "show", "HEAD:" + n + ".txt"), n);
  assert.deepEqual(names.map((n) => !!loadState(cfg).forks[n].removed), names.map(() => true));
});

test("a fork whose parent fork merged back since it was read still waits for another merge-back into that repository", async () => {
  const { repo, cfg, conf, ctx } = setup();
  const a = await makeFork(cfg, { name: "a", from: repo }, await ctx());
  commit(a.path, "a2.txt", "a\n");
  commit((await makeFork(cfg, { name: "b", from: "a" }, await ctx())).path, "b.txt", "b\n");
  commit((await makeFork(cfg, { name: "c", from: repo }, await ctx())).path, "c.txt", "c\n");
  await mergeBack(cfg, "a", {}, await ctx()); // b merges back into the repository's checkout from here on
  // c's merge takes a while in the parent (a hook, once); b's merge-back starts meanwhile.
  const hook = join(repo, ".git", "hooks", "pre-merge-commit"),
    began = join(repo, ".git", "hook-began");
  writeFileSync(hook, `#!/bin/sh\n[ -e "${began}" ] && exit 0\ntouch "${began}"\nsleep 1\n`);
  chmodSync(hook, 0o755);
  // argv[2]: the parent b's record named when this process read it, before a merged back.
  const program = `import {context,mergeBack} from ${JSON.stringify(new URL("./forks.ts", import.meta.url).href)};
    const [cfg,conf]=${JSON.stringify([cfg, conf])}, [,name,parent]=process.argv, ctx=await context(cfg,conf,[],{ claims: () => [], blocks: () => [] });
    if(parent) ctx.forks[name].parent=parent;
    await mergeBack(cfg,name,{},ctx);`;
  const run = (...args: string[]) => promisify(execFile)(process.execPath, ["--input-type=module", "-e", program, ...args], { env: { ...process.env, REX_BLOCK: "" } });
  const first = run("c");
  while (!existsSync(began)) await new Promise((r) => setTimeout(r, 20));
  await run("b", a.path);
  await first;
  assert.equal(git(repo, "status", "--porcelain"), "");
  for (const n of ["b", "c"]) assert.equal(git(repo, "show", "HEAD:" + n + ".txt"), n);
});

test("a branch name that starts with a dash is refused before Git reads it as an option", async () => {
  const { repo, cfg, ctx } = setup();
  await assert.rejects(makeFork(cfg, { name: "xM", from: repo, branch: "-M" }, await ctx()), /can't start with '-'/);
  assert.equal(git(repo, "branch", "--show-current"), "main");
  assert.equal(git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads"), "main");
});

test("catch-up fetches a base given as origin/..., for a fork and for a burst, and a branch name with a slash", async () => {
  const { dir, repo, cfg, ctx } = setup();
  const remote = join(dir, "remote.git"),
    other = join(dir, "other");
  git(dir, "clone", "-q", "--bare", repo, remote);
  git(repo, "remote", "add", "origin", remote);
  git(repo, "fetch", "-q", "origin");
  git(dir, "clone", "-q", remote, other);
  git(other, "config", "user.email", "t@example.com");
  git(other, "config", "user.name", "T");
  const here = process.cwd();
  process.chdir(repo);
  let f;
  try {
    f = await makeFork(cfg, { name: "om", base: "origin/main" }, await ctx());
  } finally {
    process.chdir(here);
  }
  commit(other, "remote.txt", "r\n");
  git(other, "push", "-q", "origin", "main");
  const r = await catchUp(cfg, "om", {}, await ctx());
  assert.deepEqual([r.state, r.base, r.behind], ["caught up", "origin/main", 1]);
  // A burst's record: origin/BASE as given is fetched, and a branch with a slash is looked up on origin too.
  commit(other, "more.txt", "m\n");
  git(other, "push", "-q", "origin", "main", "main:feature/x");
  const spawned = (base: string) => ({ b: { dir: f.path, base, base_commit: f.base_commit } });
  assert.equal(baseOf(f.path, {}, spawned("origin/main"))?.ref, "origin/main");
  assert.equal(git(repo, "rev-parse", "origin/main"), git(other, "rev-parse", "HEAD"));
  git(repo, "fetch", "-q", "origin", "feature/x:refs/remotes/origin/feature/x");
  commit(other, "last.txt", "l\n");
  git(other, "push", "-q", "origin", "main:feature/x");
  assert.equal(baseOf(f.path, {}, spawned("feature/x"))?.ref, "origin/feature/x");
  assert.equal(git(repo, "rev-parse", "origin/feature/x"), git(other, "rev-parse", "HEAD"));
});

test("a fork's name is free again once it merged back and is gone; the parent still lists both merges", async () => {
  const { repo, cfg, ctx } = setup();
  for (const file of ["one.txt", "two.txt"]) {
    const f = await makeFork(cfg, { name: "DEMO-1", from: repo }, await ctx());
    await assert.rejects(makeFork(cfg, { name: "DEMO-1", from: repo }, await ctx()), /already a fork/);
    commit(f.path, file, "x\n");
    assert.equal((await mergeBack(cfg, "DEMO-1", {}, await ctx())).removed, true);
  }
  const parent = (await ctx()).rows.find((x) => x.path === repo)!;
  assert.deepEqual(parent.merged_forks.map((m: any) => m.name), ["DEMO-1", "DEMO-1"]);
});

test("a fork of a fork follows its parent fork where that merged back: catch-up and merge-back go to the grandparent", async () => {
  const { repo, cfg, ctx } = setup();
  const a = await makeFork(cfg, { name: "a", from: repo }, await ctx());
  commit(a.path, "a2.txt", "a\n");
  const b = await makeFork(cfg, { name: "b", from: "a" }, await ctx());
  commit(b.path, "b.txt", "b\n");
  assert.equal(b.parent, a.path);
  assert.equal((await mergeBack(cfg, "a", {}, await ctx())).removed, true);
  commit(repo, "later.txt", "l\n");
  const c = await catchUp(cfg, "b", {}, await ctx());
  assert.deepEqual([c.state, c.base], ["caught up", "main"]);
  const r = await mergeBack(cfg, "b", {}, await ctx());
  assert.deepEqual([r.state, r.into, r.parent, r.paths], ["merged", "main", repo, ["b.txt"]]);
});

test("burst --fork= with nothing after it is refused, not a burst without a fork", () => {
  assert.throws(() => parse("burst", ["--fork=", "the task"]), /--fork= needs a value/);
});

test("undoing a fork removes an untouched one and leaves one that gained a commit or a file", async () => {
  const { repo, cfg, ctx } = setup();
  const clean = await makeFork(cfg, { name: "u1", from: repo }, await ctx());
  undoFork(cfg, clean);
  assert.ok(!existsSync(clean.path));
  assert.equal(git(repo, "branch", "--list", "u1"), "");
  assert.equal(loadState(cfg).forks.u1, undefined);
  const committed = await makeFork(cfg, { name: "u2", from: repo }, await ctx());
  commit(committed.path, "c.txt", "c\n");
  undoFork(cfg, committed);
  const edited = await makeFork(cfg, { name: "u3", from: repo }, await ctx());
  writeFileSync(join(edited.path, "new.txt"), "n\n");
  undoFork(cfg, edited);
  assert.ok(existsSync(join(committed.path, "c.txt")) && existsSync(join(edited.path, "new.txt")));
  assert.equal(git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/u*"), "u2\nu3");
});

test("abandon: never the main checkout; a burst's detached worktree gets a branch; --force over a working block", async () => {
  const { dir, repo, cfg, ctx } = setup();
  const wt = join(dir, "burst-wt");
  git(repo, "worktree", "add", "-q", "--detach", wt);
  const base_commit = git(repo, "rev-parse", "HEAD");
  writeFileSync(
    cfg.state,
    JSON.stringify({ spawned: { m: { name: "lead", dir: repo, branch: "main", base_commit }, w: { name: "Work Er", dir: wt, branch: "gone", base_commit } } }),
  );
  writeFileSync(join(repo, "wip.txt"), "wip\n");
  await assert.rejects(abandon(cfg, "lead", {}, await ctx()), /never abandoned/);
  assert.equal(git(repo, "status", "--porcelain"), "?? wip.txt"); // not committed on the way
  writeFileSync(join(wt, "half.txt"), "half\n");
  const there = [{ id: "w", name: "Work Er", role: "agent", cwd: wt, state: "working", spawn: {} }];
  await assert.rejects(abandon(cfg, "Work Er", {}, await ctx(there)), /still works/);
  const r = await abandon(cfg, "Work Er", { force: true }, await ctx(there));
  assert.equal(r.branch, "abandoned/work-er");
  assert.ok(!existsSync(wt));
  assert.equal(git(repo, "show", "abandoned/work-er:half.txt"), "half");
});

test("abandon by path keeps the effort's own checkout when its orchestrator is away", async () => {
  const { dir, repo, cfg, conf } = setup();
  try {
    const own = join(dir, "effort-wt");
    git(repo, "worktree", "add", "-qb", "effort", own);
    const head = git(own, "rev-parse", "HEAD");
    writeFileSync(join(own, "wip.txt"), "keep this effort's work\n");
    const effort = { ...cfg, own_checkout: { path: own, branch: "effort", base: "main", base_commit: head, main: repo } };
    const ctx = await context(effort, conf, [{ id: "agent", name: "Worker", role: "agent", cwd: repo }], nobodyElse);
    await assert.rejects(abandon(effort, own, { force: true }, ctx), /not an orphan|never abandoned/);
    assert.equal(ctx.rows.find((r) => r.path === own)?.own, true);
    assert.equal(git(own, "rev-parse", "HEAD"), head);
    assert.equal(git(own, "status", "--porcelain"), "?? wip.txt");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("submodules: changes inside one are named, and a worktree Git will not remove stays until --force", async () => {
  const { dir, repo, cfg, ctx } = setup();
  const lib = join(dir, "lib");
  mkdirSync(lib);
  git(lib, "init", "-q", "-b", "main");
  git(lib, "config", "user.email", "t@example.com");
  git(lib, "config", "user.name", "T");
  commit(lib, "l.txt", "l\n");
  git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "sub");
  git(repo, "commit", "-qm", "sub");
  const f = await makeFork(cfg, { name: "s", from: repo }, await ctx());
  git(f.path, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
  writeFileSync(join(f.path, "sub", "inside.txt"), "x\n");
  const here = process.cwd();
  process.chdir(f.path);
  try {
    await assert.rejects(checkpoint(cfg, "state", await ctx()), /only submodule changes \(sub\): commit inside the submodule first/);
  } finally {
    process.chdir(here);
  }
  await assert.rejects(abandon(cfg, "s", {}, await ctx()), /only submodule changes/);
  rmSync(join(f.path, "sub", "inside.txt"));
  commit(f.path, "s.txt", "s\n");
  assert.match((await mergeBack(cfg, "s", {}, await ctx())).kept, /submodules.*abandon s --force/);
  await assert.rejects(abandon(cfg, "s", {}, await ctx()), /submodules.*abandon s --force/);
  assert.ok(existsSync(f.path));
  assert.equal(loadState(cfg).forks.s.abandoned, undefined);
  await abandon(cfg, "s", { force: true }, await ctx());
  assert.ok(!existsSync(f.path));
});

test("catch-up --allow-conflicts starts the merge and leaves it to resolve", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "k", from: repo }, await ctx());
  commit(f.path, "a.txt", "fork\n");
  commit(repo, "a.txt", "parent\n");
  const head = git(f.path, "rev-parse", "HEAD");
  assert.deepEqual((await catchUp(cfg, "k", {}, await ctx())).conflicts, ["a.txt"]);
  assert.equal(git(f.path, "status", "--porcelain"), "");
  assert.equal((await catchUp(cfg, "k", { allowConflicts: true }, await ctx())).state, "resolving");
  assert.equal(git(f.path, "rev-parse", "MERGE_HEAD"), git(repo, "rev-parse", "HEAD"));
  assert.equal(git(f.path, "rev-parse", "HEAD"), head);
});

test("a writer who never checkpoints: the fork starts from the last commit after the wait and lists what it left out", async () => {
  const { repo, cfg, conf, ctx } = setup();
  writeFileSync(join(repo, "a.txt"), "half\n");
  const blocks = [{ id: "w1", name: "writer", role: "agent", cwd: repo, state: "working", spawn: {} }];
  const f = await makeFork(cfg, { name: "t", from: repo, pollMs: 5 }, await context(cfg, { ...conf, fork_checkpoint_seconds: 0.05 }, blocks, nobodyElse));
  assert.deepEqual([f.how, f.left_out, f.base_commit], ["timeout", ["a.txt"], git(repo, "rev-parse", "HEAD")]);
});

test("a retired burst's worktree is still one Effort made", () => {
  const rows = assemble({
    trees: new Map([["/r", [{ path: "/r", head: "1", branch: "main" }, { path: "/w", head: "2", branch: "x" }]]]),
    changes: new Map(),
    blocks: [],
    prs: [{ branch: "x", repo: null, n: 3, state: "OPEN", url: "" }],
    repos: new Map(),
    exists: () => true,
    spawned: { gone: { name: "X-1", dir: "/w", branch: "x", base: "main", base_commit: "1", parent_checkout: "/r" } },
  });
  assert.deepEqual([rows[1]!.by_effort, rows[1]!.base, rows[1]!.made_by], [true, "main", "X-1"]);
  assert.doesNotMatch(checkoutLines(rows)[1]!, /not made by Effort/);
});

test("after an aborted --resolve parent, the merge-back that lands lists only what the fork changed", async () => {
  const { repo, cfg, ctx } = setup();
  const f = await makeFork(cfg, { name: "z", from: repo }, await ctx());
  commit(f.path, "a.txt", "fork\n");
  commit(repo, "a.txt", "parent\n");
  assert.equal((await mergeBack(cfg, "z", { resolve: "parent" }, await ctx())).state, "resolving in parent");
  git(repo, "merge", "--abort");
  commit(repo, "unrelated1.txt", "1\n");
  commit(repo, "unrelated2.txt", "2\n");
  assert.equal((await mergeBack(cfg, "z", { resolve: "fork" }, await ctx())).state, "resolving in fork");
  writeFileSync(join(f.path, "a.txt"), "both\n");
  git(f.path, "add", ".");
  git(f.path, "commit", "-qm", "resolved");
  const r = await mergeBack(cfg, "z", {}, await ctx());
  assert.deepEqual([r.state, r.paths], ["merged", ["a.txt"]]);
  assert.equal(loadState(cfg).forks.z.merged.files, 1);
});
