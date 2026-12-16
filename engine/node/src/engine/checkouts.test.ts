import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { roles } from "./model.ts";
import type { Bag } from "./core.ts";
import { assemble, blockCheckout, checkoutLines, changedPaths, checkoutsOf, parseWorktrees } from "./checkouts.ts";
import { starter } from "./burst.ts";
import { context, makeFork } from "./forks.ts";
import { jj, revision } from "./jjCheckouts.ts";

test("worktree porcelain parses branches, detached heads, bare and prunable entries", () => {
  const out = [
    "worktree /r/main", "HEAD aaa", "branch refs/heads/main", "",
    "worktree /r/wt-a", "HEAD bbb", "branch refs/heads/feature/a", "",
    "worktree /r/wt-b", "HEAD ccc", "detached", "",
    "worktree /r/gone", "HEAD ddd", "branch refs/heads/gone", "prunable gitdir file points to non-existent location", "",
  ].join("\0");
  assert.deepEqual(parseWorktrees(out), [
    { path: "/r/main", head: "aaa", branch: "main" },
    { path: "/r/wt-a", head: "bbb", branch: "feature/a" },
    { path: "/r/wt-b", head: "ccc", branch: null },
    { path: "/r/gone", head: "ddd", branch: "gone", prunable: true },
  ]);
});

test("status counts one path per record, and a rename once", () => {
  assert.deepEqual(changedPaths(""), []);
  assert.deepEqual(changedPaths(" M a.ts\0?? b.ts\0R  new.ts\0old.ts\0"), ["a.ts", "b.ts", "new.ts"]);
});

test("the writer is the orchestrator or the first unshared block; the rest are helpers; orphans and PRs show", () => {
  const blocks = [
    { id: "o", name: "Orchestrator", role: "orchestrator", top: "/r/main", spawn: {} },
    { id: "w", name: "impl", role: "agent", top: "/r/wt-a", spawn: { dir: "/r/wt-a", branch: "a", name: "impl", base: "origin/main", base_commit: "abc", parent_checkout: "/r/main" } },
    { id: "h", name: "tester", role: "agent", top: "/r/wt-a", spawn: { shared: true } },
    { id: "s", name: "server", role: "service", top: "/r/wt-a", spawn: {} },
  ];
  const rows = assemble({
    trees: new Map([["/r/main", [
      { path: "/r/main", head: "1", branch: "main" },
      { path: "/r/wt-a", head: "2", branch: "a" },
      { path: "/r/wt-old", head: "3", branch: "old" },
      { path: "/r/wt-pr", head: "4", branch: "pr-branch" },
    ]]]),
    changes: new Map([["/r/wt-a", 2]]),
    blocks,
    prs: [
      { branch: "pr-branch", repo: "o/r", n: 7, state: "MERGED", url: "u7" },
      { branch: "a", repo: "o/r", n: 9, state: "OPEN", url: "u9" },
      { branch: "a", repo: "other/x", n: 1, state: "OPEN", url: "x1" },
    ],
    repos: new Map([["/r/main", "o/r"]]),
    exists: () => true,
  });
  const by = Object.fromEntries(rows.map((r) => [r.path, r]));
  assert.equal(by["/r/main"].kind, "main");
  assert.equal(by["/r/main"].writer, "Orchestrator");
  assert.equal(by["/r/main"].orphan, false);
  const a = by["/r/wt-a"];
  assert.deepEqual([a.writer, a.helpers, a.writers, a.changes], ["impl", ["tester"], 1, 2]);
  assert.deepEqual([a.base, a.base_commit, a.parent, a.made_by], ["origin/main", "abc", "/r/main", "impl"]);
  assert.deepEqual(a.pr, { repo: "o/r", n: 9, state: "open", url: "u9" });
  assert.equal(a.blocks.includes("s"), false, "a service is not a worker in the checkout");
  assert.equal(by["/r/wt-old"].orphan, true);
  assert.equal(by["/r/wt-old"].changes, null);
  assert.equal(by["/r/wt-pr"].orphan, false, "a worktree with a PR is not an orphan");
  assert.deepEqual(blockCheckout(blocks[2], rows), { checkout: "/r/wt-a", checkout_role: "helper" });
  assert.deepEqual(blockCheckout(blocks[1], rows), { checkout: "/r/wt-a", checkout_role: "writer" });
  assert.match(checkoutLines([a], "/r").join(), /~\/wt-a .*from origin\/main .*2 changed, #9 open .*writer impl; helpers tester/);
});

test("two unshared blocks in one checkout are flagged, and a checkout Git does not list still shows", () => {
  const rows = assemble({
    trees: new Map(),
    changes: new Map(),
    blocks: [
      { id: "1", name: "a", role: "agent", top: "/jj/ws", main: "/jj/main", jj: true, spawn: {} },
      { id: "2", name: "b", role: "agent", top: "/jj/ws", main: "/jj/main", jj: true, spawn: {} },
    ],
    prs: [],
    repos: new Map(),
  });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].kind, rows[0].main, rows[0].writers, rows[0].missing], ["jj", "/jj/main", 2, true]);
  assert.match(checkoutLines(rows).join(), /MISSING.*TWO WRITERS/);
});

test("a helper started --dir in a worktree later does not take over what made it", () => {
  const maker = { dir: "/r/wt", branch: "wt", name: "impl", base: "main", base_commit: "abc", parent_checkout: "/r/main" };
  const helper = { dir: "/r/wt", branch: "wt", name: "help", base: null, parent_checkout: null, shared: true };
  const rows = (order: unknown[]) =>
    assemble({
      trees: new Map([["/r/main", [{ path: "/r/main", head: "1", branch: "main" }, { path: "/r/wt", head: "2", branch: "wt" }]]]),
      changes: new Map(),
      blocks: order as never,
      prs: [],
      repos: new Map([["/r/main", "o/r"]]),
      exists: () => true,
    }).find((c) => c.path === "/r/wt")!;
  const w = { id: "w", name: "impl", role: "agent", top: "/r/wt", spawn: maker };
  const h = { id: "h", name: "help", role: "agent", top: "/r/wt", spawn: helper };
  for (const order of [[w, h], [h, w]]) {
    const c = rows(order);
    assert.equal(c.made_by, "impl");
    assert.equal(c.base, "main");
    assert.equal(c.parent, "/r/main");
  }
  // A --dir burst alone (into another effort's worktree, or one made by hand) made nothing: abandon must not name it.
  assert.deepEqual([rows([h]).made_by, rows([h]).base], [null, null]);
});

test("checkout status reads leave the Git index untouched", async () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "effort-read-checkout-")));
  const previousLocks = process.env.GIT_OPTIONAL_LOCKS;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { stdio: "pipe" });
  try {
    git("init", "-q", "-b", "main");
    const tracked = join(repo, "tracked.txt");
    writeFileSync(tracked, "unchanged");
    git("add", "tracked.txt");
    git("commit", "-qm", "initial");
    const index = join(repo, ".git", "index");
    const before = readFileSync(index);
    // Git can refresh the index even when the tracked content has not changed.
    utimesSync(tracked, 1_000_000_000, 1_000_000_000);
    process.env.GIT_OPTIONAL_LOCKS = "1";
    const rows = await checkoutsOf([], [], { forks: { a: { main: repo } } });
    assert.equal(rows.find(row => row.path === repo)?.changes, 0);
    assert.ok(readFileSync(index).equals(before), "a checkout snapshot must not rewrite the Git index");
  } finally {
    if (previousLocks === undefined) delete process.env.GIT_OPTIONAL_LOCKS;
    else process.env.GIT_OPTIONAL_LOCKS = previousLocks;
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a real repository lists its worktrees with their uncommitted changes", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "effort-checkouts-")));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { stdio: "pipe" });
  try {
    const main = join(root, "repo");
    mkdirSync(main);
    git(main, "init", "-q", "-b", "main");
    writeFileSync(join(main, "a.txt"), "a");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "a");
    git(main, "worktree", "add", "-q", "-b", "side", join(root, "side"));
    writeFileSync(join(root, "side", "b.txt"), "b");
    mkdirSync(join(root, "side", "coverage"));
    for (const f of ["x", "y", "z"]) writeFileSync(join(root, "side", "coverage", f), f);
    const blocks = () => [{ id: "x", name: "worker", role: "agent", cwd: join(root, "side"), spawn: {} }];
    let dirty = new Map<string, string[]>();
    const rows = await checkoutsOf(blocks(), [], { dirty });
    const by = Object.fromEntries(rows.map((r) => [r.path, r]));
    assert.deepEqual([by[main].kind, by[main].branch, by[main].changes, by[main].writer], ["main", "main", 0, null]);
    const side = by[join(root, "side")];
    assert.deepEqual([side.kind, side.branch, side.changes, side.writer, side.orphan], ["worktree", "side", 2, "worker", false]);
    assert.deepEqual(dirty.get(join(root, "side")), ["b.txt", "coverage/"], "an untracked folder counts once");
    // A checkout with a policy lists every untracked file, for collisions and the timeline; its count stays the same.
    dirty = new Map();
    const policy = { [join(root, "side")]: { x: { name: "worker", role: "writer" as const, owns: ["src"] } } };
    const shared = await checkoutsOf(blocks(), [], { dirty, policy });
    assert.equal(shared.find((r) => r.path === join(root, "side"))!.changes, 2);
    assert.deepEqual(dirty.get(join(root, "side"))!.sort(), ["b.txt", "coverage/x", "coverage/y", "coverage/z"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a colocated Jujutsu primary lists idle native workspaces alongside its Git worktrees", {
  skip: spawnSync("jj", ["--no-integrate-operation", "version"]).status !== 0,
}, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "effort-mixed-checkouts-")));
  const config = process.env.JJ_CONFIG;
  t.after(() => {
    if (config === undefined) delete process.env.JJ_CONFIG;
    else process.env.JJ_CONFIG = config;
    rmSync(root, { recursive: true, force: true });
  });
  const settings = join(root, "jj.toml");
  writeFileSync(settings, '[user]\nname = "Test"\nemail = "test@example.com"\n');
  process.env.JJ_CONFIG = settings;
  const main = join(root, "main"), side = join(root, "side"), mixed = join(root, "mixed"), native = join(root, "native");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  git(main, "commit", "-q", "--allow-empty", "-m", "base");
  jj(root, "git", "init", "--colocate", main);
  git(main, "worktree", "add", "-q", "-b", "side", side);
  const base = git(main, "rev-parse", "HEAD");
  jj(main, "workspace", "add", "--colocate", "--name", "mixed", "--revision=" + base, mixed);
  jj(main, "workspace", "add", "--no-colocate", "--name", "native", native);
  const cfg = { _path: join(root, "effort.json"), name: "test", state: join(root, "state.json"), session: "" };
  const ctx = await context(cfg, { ...starter, worktrees: join(root, "forks") }, [], { claims: () => [], blocks: () => [] });
  const f = await makeFork(cfg, { name: "new-fork", from: native, bootstrap: null }, ctx);
  const rows = await checkoutsOf([{ id: "o", name: "orchestrator", role: "orchestrator", cwd: main, spawn: {} }], [], { forks: ctx.forks, elsewhere: { claims: () => [], blocks: () => [] } });
  assert.equal(rows.length, 5);
  assert.equal(new Set(rows.map((r) => r.path)).size, 5);
  const at = (path: string) => rows.find((r) => r.path === path)!;
  for (const path of [main, side, mixed]) {
    const row = at(path);
    assert.deepEqual([row.kind, row.head, row.branch], [
      path === main ? "main" : "worktree", git(path, "rev-parse", "HEAD"), git(path, "branch", "--show-current") || null,
    ]);
  }
  assert.deepEqual([at(native).kind, at(native).head, at(native).orphan], ["jj", revision(native), true]);
  assert.deepEqual([at(f.path).kind, at(f.path).head, at(f.path).parent, at(f.path).fork, at(f.path).orphan],
    ["jj", revision(f.path), native, f.name, false]);
});

test("the burst that made a worktree names it, not a later shared burst into it; a fork is no orphan", () => {
  const rows = assemble({
    trees: new Map([["/r", [{ path: "/r", head: "1", branch: "main" }, { path: "/w", head: "2", branch: "w" }, { path: "/f", head: "3", branch: "f" }]]]),
    changes: new Map(),
    blocks: [
      { id: "h", name: "helper", role: "agent", top: "/w", spawn: { dir: "/w", branch: "w", name: "helper", shared: true } },
      { id: "w", name: "writer", role: "agent", top: "/w", spawn: { dir: "/w", branch: "w", name: "writer", base: "main", base_commit: "1", parent_checkout: "/r" } },
    ],
    prs: [],
    repos: new Map(),
    forks: { f: { name: "f", path: "/f", parent: "/w", base: "w", base_commit: "2" }, old: { name: "old", parent: "/w", branch: "old", removed: "t", merged: { into: "w", commit: "9", at: "t", files: 3 } } },
    exists: () => true,
  });
  const [, w, f] = rows;
  assert.equal(w!.made_by, "writer");
  assert.equal(w!.base, "main");
  assert.deepEqual(w!.merged_forks.map((m: any) => m.name), ["old"]);
  assert.equal(f!.fork, "f");
  assert.equal(f!.parent, "/w");
  assert.equal(f!.orphan, false);
});

test("an effort's own checkout says what it was made from, like a burst's", () => {
  const rows = assemble({
    trees: new Map([["/r/main", [{ path: "/r/main", head: "1", branch: "main" }, { path: "/w/main-pay", head: "2", branch: "pay" }]]]),
    changes: new Map(),
    blocks: [{ id: "o", name: "Orchestrator", role: "orchestrator", top: "/w/main-pay", spawn: {} }],
    prs: [],
    repos: new Map([["/r/main", null]]),
    exists: () => true,
    made: [{ path: "/w/main-pay", branch: "pay", base: "origin/main", base_commit: "abc", parent_checkout: "/r/main", name: "Orchestrator" }],
  });
  const own = rows.find((r) => r.path === "/w/main-pay")!;
  assert.equal(own.base, "origin/main");
  assert.equal(own.base_commit, "abc");
  assert.equal(own.parent, "/r/main");
  assert.equal(own.made_by, "Orchestrator");
  assert.equal(own.writer, "Orchestrator");
});

test("the effort's own checkout is marked own; a burst's worktree and a fork are not", () => {
  const rows = assemble({
    trees: new Map([["/r/main", [{ path: "/r/main", branch: "main", head: "a" }, { path: "/w/own", branch: "pay", head: "b" }, { path: "/w/side", branch: "side", head: "c" }]]]),
    changes: new Map(),
    blocks: [],
    prs: [],
    repos: new Map(),
    forks: { side: { name: "side", path: "/w/side", branch: "side", base: "pay", base_commit: "b", parent: "/w/own" } },
    made: [{ path: "/w/own", branch: "pay", base: "origin/main", base_commit: "abc", parent_checkout: "/r/main", name: "Orchestrator" }],
    exists: () => true,
  });
  const at = (p: string) => rows.find((r) => r.path === p)!;
  assert.equal(at("/w/own").own, true);
  assert.deepEqual([at("/w/side").own, at("/w/side").fork, at("/w/side").parent], [undefined, "side", "/w/own"]);
  assert.equal(at("/r/main").own, undefined);
});

test("checkouts: writers of separate areas are no TWO WRITERS; overlapping areas and unnamed second writers are", () => {
  const row = (policy: object | undefined) => {
    const rows = assemble({
      trees: new Map([["/r/main", [{ path: "/r/main", branch: "main", head: "a" }, { path: "/w/x", branch: "x", head: "b" }]]]),
      changes: new Map(),
      blocks: [
        { id: "A", name: "api", role: "agent", top: "/w/x", spawn: {} },
        { id: "D", name: "docs", role: "agent", top: "/w/x", spawn: {} },
      ],
      prs: [],
      repos: new Map(),
      policy: policy ? { "/w/x": policy as any } : undefined,
      exists: () => true,
    });
    return checkoutLines(rows.filter((r) => r.path === "/w/x")).join("\n");
  };
  assert.doesNotMatch(row({ A: { name: "api", role: "writer", owns: ["src"] }, D: { name: "docs", role: "writer", owns: ["docs"] } }), /TWO WRITERS/);
  assert.match(row({ A: { name: "api", role: "writer", owns: ["src"] }, D: { name: "docs", role: "writer", owns: ["src/api"] } }), /TWO WRITERS/);
  assert.match(row(undefined), /TWO WRITERS/);
});

test("a new effort's checkout and a new burst's are no orphans while their harness is still starting", () => {
  // As Rex reports them before the harness has published a status: no app, the supervisor (node) in the foreground.
  const starting = (id: string, label: string, cwd: string) => ({ id, label, name: label, wlabel: label, app: "", proc: "node", cwd, top: cwd });
  const cfg = { orchestrator: "Orchestrator", own_checkout: { path: "/r/wt-effort", branch: "effort", base: "origin/main", base_commit: "abc" } };
  const st = {
    spawned: { b: { name: "impl", kind: "claude", dir: "/r/wt-b", branch: "b", base: "origin/main", base_commit: "abc" }, s: { name: "server", cmd: "npm run dev" } },
    archived: {}, transcripts: {},
  };
  const blocks = roles(cfg, [
    starting("o", "Orchestrator", "/r/wt-effort"),
    starting("b", "impl", "/r/wt-b"),
    starting("s", "server", "/r/wt-b"),
    // An unlabeled shell split into the Orchestrator window takes the window's name; it is not the orchestrator.
    { id: "x", label: "", name: "Orchestrator", wlabel: "Orchestrator", app: "", proc: "zsh", cwd: "/r/main", top: "/r/main" },
  ], st);
  assert.deepEqual(blocks.map((b) => b.role), ["orchestrator", "agent", "service", "shell"]);
  for (const b of blocks) b.spawn = (st.spawned as Bag)[b.id] ?? {};
  const rows = assemble({
    trees: new Map([["/r/main", [
      { path: "/r/main", head: "a", branch: "main" },
      { path: "/r/wt-effort", head: "a", branch: "effort" },
      { path: "/r/wt-b", head: "a", branch: "b" },
      { path: "/r/wt-left", head: "a", branch: "left" },
    ]]]),
    changes: new Map(), blocks, prs: [], repos: new Map([["/r/main", null]]), exists: () => true,
    made: [{ ...cfg.own_checkout, name: "Orchestrator" }],
  });
  const by = Object.fromEntries(rows.map((r) => [r.path, r]));
  assert.deepEqual([by["/r/wt-effort"].orphan, by["/r/wt-effort"].writer], [false, "Orchestrator"]);
  assert.deepEqual([by["/r/wt-b"].orphan, by["/r/wt-b"].writer], [false, "impl"]);
  assert.equal(by["/r/wt-left"].orphan, true, "a worktree no block works in is still an orphan");
});

test("a burst running a plain command keeps its worktree from being an orphan, so sweep never offers to abandon it (EFT-300)", () => {
  const cfg = { orchestrator: "Orchestrator" };
  const st = { spawned: { c: { name: "qa-x", kind: null, dir: "/r/wt-x", branch: "x", base: "origin/main", base_commit: "abc" } }, archived: {}, transcripts: {} };
  const blocks = roles(cfg, [{ id: "c", label: "qa-x", name: "qa-x", wlabel: "qa-x", app: "", proc: "sleep", cwd: "/r/wt-x", top: "/r/wt-x" }], st);
  assert.equal(blocks[0]!.role, "service", "a command burst keeps the role of what it runs");
  for (const b of blocks) b.spawn = (st.spawned as Bag)[b.id];
  const rows = assemble({
    trees: new Map([["/r/main", [{ path: "/r/main", head: "a", branch: "main" }, { path: "/r/wt-x", head: "a", branch: "x" }]]]),
    changes: new Map(), blocks, prs: [], repos: new Map([["/r/main", null]]), exists: () => true, spawned: st.spawned,
  });
  const x = rows.find((r) => r.path === "/r/wt-x")!;
  assert.deepEqual([x.orphan, x.writer, x.made_by], [false, null, "qa-x"]);
});

test("a project lead is its recorded block; a legacy lead with none still waits for its harness", () => {
  const lead = { id: "l", label: "Lead", name: "Lead", wlabel: "Lead", app: "", proc: "node", cwd: "/r" };
  const cfg = { orchestrator: "Lead", project_lead: "p" };
  const st = { spawned: {}, archived: {}, transcripts: {}, project_lead: { block: "l" } };
  assert.equal(roles(cfg, [{ ...lead }], st)[0].role, "orchestrator");
  assert.equal(roles(cfg, [{ ...lead }], { ...st, project_lead: undefined })[0].role, "service");
});
