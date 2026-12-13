import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clashes,
  commitVerdict,
  dropInheritedGuard,
  editVerdict,
  fixedPart,
  guardOf,
  handOver,
  inArea,
  installGuard,
  needsGuard,
  nodePath,
  overlaps,
  parseOwns,
  parseRefUpdates,
  policyFor,
  refVerdict,
  removeGuard,
  switchVerdict,
  type GuardContext,
} from "./ownership.ts";

const texts = {
  guard_helper_commit: "HELPER {name}",
  guard_outside: "OUTSIDE {name} {owns} {paths}",
  guard_stash: "STASH {others}",
  guard_reset: "RESET {ref}",
  guard_moved: "MOVED {ref}",
  guard_switch: "SWITCH {was} {now}",
  edit_outside: "EDIT {path} {owner}",
};

test("an area owns the paths it names and everything under them; globs stay within a folder unless **", () => {
  assert.ok(inArea("src/api/x.ts", ["src/api"]));
  assert.ok(inArea("src/api", ["src/api"]));
  assert.ok(inArea("src/api/name\nline.ts", ["src/api"]));
  assert.ok(!inArea("src/api\n", ["src/api"]));
  assert.ok(!inArea("src/apix/y.ts", ["src/api"]));
  assert.ok(inArea("docs/a.md", ["docs/*.md"]));
  assert.ok(!inArea("docs/sub/a.md", ["docs/*.md"]));
  assert.ok(inArea("docs/sub/a.md", ["docs/**/*.md"]));
  assert.ok(inArea("a.ts", ["**/*.ts"]));
  assert.ok(inArea("anything", []), "no area is the whole checkout");
  assert.equal(fixedPart("src/**/x.ts"), "src");
  assert.equal(fixedPart("*.md"), "");
});

test("areas overlap when one can name a file of the other; the whole checkout overlaps everything", () => {
  assert.ok(overlaps([], ["src"]));
  assert.ok(overlaps(["src"], ["src/api"]));
  assert.ok(!overlaps(["src/api"], ["src/web"]));
  assert.ok(!overlaps(["src/api"], ["docs/*.md"]));
  assert.ok(overlaps(["docs"], ["docs/*.md"]));
  assert.ok(overlaps(["docs/a.md"], ["docs/*.md"]));
  assert.ok(!overlaps(["docs/a.txt"], ["docs/*.md"]));
  assert.ok(overlaps(["src/api"], ["src/**/*.ts"]));
  assert.ok(overlaps(["src/*.ts"], ["src/*.css"]), "two globs in one folder count as overlapping");
  assert.ok(!overlaps(["src/*.ts"], ["docs/*.md"]));
});

test("--owns values become areas relative to the checkout", () => {
  assert.deepEqual(parseOwns(["./src/api/", "docs,README.md", "/r/c/lib"], "/r/c"), ["src/api", "docs", "README.md", "lib"]);
  assert.throws(() => parseOwns(["/elsewhere"], "/r/c"), /not inside/);
  assert.throws(() => parseOwns(["."], "/r/c"), /whole checkout/);
  assert.throws(() => parseOwns(["../x"], "/r/c"), /inside the checkout/);
  assert.throws(() => parseOwns(["src/*.{ts,tsx}"], "/r/c"), /braces/, "a brace list would be cut at its comma");
  assert.throws(() => parseOwns(["src/[z-a]*"], "/r/c"), /not a glob rex-effort can read/);
});

test("the checkout policy: recorded parts survive a harness switch, defaults fill the rest, gone blocks drop", () => {
  const saved = { OLD: { name: "a", role: "writer" as const, owns: ["src"] }, GONE: { name: "g", role: "helper" as const, owns: [] } };
  const here = [
    { id: "NEW", name: "a", role: "agent", chain: ["OLD", "NEW"] },
    { id: "O", name: "orch", role: "orchestrator" },
    { id: "H", name: "h", role: "agent", spawn: { shared: true } },
  ];
  const pol = policyFor(saved, here);
  assert.deepEqual(pol, {
    NEW: { name: "a", role: "writer", owns: ["src"] },
    O: { name: "orch", role: "writer", owns: [] },
    H: { name: "h", role: "helper", owns: [] },
  });
  assert.deepEqual(clashes(pol, ["docs"]).map((m) => m.name), ["orch"], "the orchestrator writes the whole checkout");
  assert.deepEqual(clashes({ A: { name: "a", role: "writer", owns: ["src"] } }, ["docs"]), []);
  assert.ok(needsGuard(pol));
  assert.ok(!needsGuard({ A: { name: "a", role: "writer", owns: [] } }));
});

const ctx = (role: "writer" | "helper", owns: string[] = [], others = ["b"]): GuardContext => ({
  member: { name: "a", role, owns },
  others,
  checkout: "/c",
  texts,
});

test("helpers do not commit; a writer commits only inside its area", () => {
  assert.equal(commitVerdict(ctx("helper"), ["x"]).refuse, "HELPER a");
  assert.equal(commitVerdict(ctx("writer", ["src"]), ["src/a", "docs/b"]).refuse, "OUTSIDE a src docs/b");
  assert.deepEqual(commitVerdict(ctx("writer", ["src"]), ["src/a"]), {});
  assert.deepEqual(commitVerdict(ctx("writer"), ["anything"]), {});
});

test("ref updates: a stash is refused when shared, a helper's commit or reset refused, other moves reported", () => {
  const z = "0".repeat(40);
  const git = (child: boolean, paths: string[] = []) => ({
    headRef: "refs/heads/main",
    current: "aaa",
    parents: (c: string) => (c === "bbb" && child ? ["aaa"] : []),
    paths: () => paths,
  });
  const stash = parseRefUpdates(`${z} sss refs/stash\n`);
  assert.equal(refVerdict(ctx("writer"), stash, git(false)).what, "stash");
  assert.deepEqual(refVerdict(ctx("writer", [], []), stash, git(false)), {}, "alone in a checkout, a writer may stash");
  const commit = parseRefUpdates(`${z} bbb HEAD\naaa bbb refs/heads/main\n`);
  assert.equal(refVerdict(ctx("helper"), commit, git(true)).what, "commit");
  assert.equal(refVerdict(ctx("writer", ["src"]), commit, git(true, ["docs/x"])).what, "outside");
  assert.deepEqual(refVerdict(ctx("writer", ["src"]), commit, git(true, ["src/x"])), {});
  assert.equal(refVerdict(ctx("helper"), commit, git(false)).what, "reset");
  assert.equal(refVerdict(ctx("writer"), commit, git(false)).report, "MOVED refs/heads/main");
  assert.deepEqual(refVerdict(ctx("writer"), parseRefUpdates(`${z} ref:refs/heads/x HEAD\n`), git(false)), {}, "a switch is post-checkout's");
  assert.deepEqual(refVerdict(ctx("helper"), parseRefUpdates(`${z} ccc refs/heads/other\n`), git(false)), {}, "a new branch is fine");
});

test("ref updates: an amend is checked like a commit; a merge or a rebase is reported for a writer, refused for a helper", () => {
  const graph: Record<string, string[]> = { bbb: ["aaa"], amended: ["aaa"], merge: ["bbb", "theirs"], rebased: ["onto"] };
  const git = (o: { headRef?: string | null; paths?: string[]; replaying?: boolean } = {}) => ({
    headRef: o.headRef === undefined ? "refs/heads/main" : o.headRef,
    branchRef: "refs/heads/main",
    current: "bbb",
    parents: (c: string) => graph[c] ?? [],
    paths: () => o.paths ?? ["docs/x"],
    replaying: () => !!o.replaying,
  });
  const amend = parseRefUpdates("bbb amended refs/heads/main\n");
  assert.equal(refVerdict(ctx("writer", ["src"]), amend, git()).what, "outside", "an amend outside the area is refused");
  assert.deepEqual(refVerdict(ctx("writer", ["src"]), amend, git({ paths: ["src/a"] })), {}, "an amend inside it is not reported as a move");
  const merge = parseRefUpdates("bbb merge refs/heads/main\n");
  assert.equal(refVerdict(ctx("writer", ["src"]), merge, git()).report, "MOVED refs/heads/main", "a writer's merge brings others' paths: reported");
  assert.equal(refVerdict(ctx("helper"), merge, git()).what, "commit");
  // A rebase: HEAD detached, commits (other writers' among them) replayed one by one, then the branch moved.
  const pick = parseRefUpdates("onto rebased HEAD\n");
  assert.deepEqual(refVerdict(ctx("writer", ["src"]), pick, git({ headRef: null, replaying: true })), {}, "a replayed commit does not stop the rebase");
  assert.equal(refVerdict(ctx("helper"), pick, git({ headRef: null, replaying: true })).what, "commit");
  assert.equal(refVerdict(ctx("writer", ["src"]), parseRefUpdates("bbb rebased refs/heads/main\n"), git({ headRef: null, replaying: true })).report, "MOVED refs/heads/main", "the rebased branch is reported though HEAD is detached");
  assert.deepEqual(switchVerdict(ctx("writer"), "main", null, true), {}, "a rebase detaching HEAD is not a switch");
  assert.deepEqual(refVerdict(ctx("helper"), parseRefUpdates("rebased bbb HEAD\n"), { ...git({ headRef: null, replaying: true }), origHead: () => "bbb" }), {}, "a helper may abort a rebase: HEAD goes back to where it started");
  // A fast-forward to one upstream commit has the shape of a commit, but some ref already holds it.
  const pull = parseRefUpdates("aaa bbb refs/heads/main\n");
  assert.equal(refVerdict(ctx("writer", ["src"]), pull, { ...git(), current: "aaa", fresh: () => false }).report, "MOVED refs/heads/main");
  assert.equal(refVerdict(ctx("writer", ["src"]), pull, { ...git(), current: "aaa", fresh: () => true }).what, "outside");
  assert.equal(refVerdict(ctx("helper"), pull, { ...git(), current: "aaa", fresh: () => false }).what, "reset", "a helper's fast-forward is still refused");
});

test("a branch switch in a shared checkout is reported; an edit outside the area is refused", () => {
  assert.equal(switchVerdict(ctx("writer"), "main", "x").report, "SWITCH main x");
  assert.deepEqual(switchVerdict(ctx("writer", [], []), "main", "x"), {});
  assert.deepEqual(switchVerdict(ctx("writer"), "main", "main"), {});
  assert.equal(editVerdict(ctx("writer", ["src"]), "docs/a", ["b"]).refuse, "EDIT docs/a b");
  assert.deepEqual(editVerdict(ctx("writer", ["src"]), "src/a", []), {});
});

test("the hooks run a Node that survives a Homebrew upgrade", () => {
  assert.equal(nodePath("/usr/local/bin/node"), "/usr/local/bin/node");
  assert.equal(nodePath("/nowhere/Cellar/node/26.0.0/bin/node"), "/nowhere/Cellar/node/26.0.0/bin/node");
});

const gitEnv = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

test("the guard lets a writer in a shared checkout rebase onto and merge upstream work outside its area", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "guard-")));
  try {
    const repo = join(tmp, "r");
    const g = (env: Record<string, string>, ...args: string[]) =>
      spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, ...env, ...gitEnv } });
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    mkdirSync(join(repo, "src"));
    mkdirSync(join(repo, "docs"));
    writeFileSync(join(repo, "src/a"), "1");
    writeFileSync(join(repo, "docs/b"), "1");
    g({}, "add", "-A");
    g({}, "commit", "-qm", "init");
    g({}, "branch", "up");
    g({}, "switch", "-q", "up");
    writeFileSync(join(repo, "docs/c"), "upstream");
    g({}, "add", "-A");
    g({}, "commit", "-qm", "upstream docs");
    g({}, "switch", "-q", "main");
    writeFileSync(join(repo, "docs/b"), "2");
    g({}, "commit", "-qam", "D's docs");
    installGuard({
      stateDir: join(tmp, "state"),
      checkout: repo,
      effort: "t",
      state: join(tmp, "state", "state.json"),
      texts,
      members: { W: { name: "w", role: "writer", owns: ["src"] }, D: { name: "d", role: "writer", owns: ["docs"] } },
    });
    writeFileSync(join(repo, "src/a"), "2");
    assert.equal(g({ REX_BLOCK: "W" }, "commit", "-qam", "w's src").status, 0);
    let r = g({ REX_BLOCK: "W" }, "commit", "--amend", "-qm", "w's src, amended");
    assert.equal(r.status, 0);
    assert.doesNotMatch(r.stderr, /MOVED/, "an amend is a commit, not a move");
    const tip = g({}, "rev-parse", "HEAD").stdout.trim();
    r = g({ REX_BLOCK: "W" }, "merge", "-q", "--no-edit", "up");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /MOVED refs\/heads\/main/);
    assert.equal(g({}, "reset", "-q", "--hard", tip).status, 0);
    r = g({ REX_BLOCK: "W" }, "rebase", "-q", "up");
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /SWITCH/, "a rebase is not a branch switch");
    assert.match(r.stderr, /MOVED refs\/heads\/main/);
    assert.equal(g({}, "branch", "--show-current").stdout.trim(), "main");
    assert.equal(g({}, "status", "--porcelain").stdout, "");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the guard runs the checkout's own hooks without the block's identity: a lint-staged backup stash passes", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "guard-")));
  try {
    const repo = join(tmp, "r");
    const g = (env: Record<string, string>, ...args: string[]) =>
      spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, ...env, ...gitEnv } });
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "src/a"), "1");
    g({}, "add", "-A");
    g({}, "commit", "-qm", "init");
    // What lint-staged does before it runs: a backup with `git stash create` and `git stash store`.
    writeFileSync(join(repo, ".git/hooks/pre-commit"), '#!/bin/sh\nset -e\ns=$(git stash create)\n[ -z "$s" ] || git stash store -m backup "$s"\n');
    chmodSync(join(repo, ".git/hooks/pre-commit"), 0o755);
    installGuard({
      stateDir: join(tmp, "state"),
      checkout: repo,
      effort: "t",
      state: join(tmp, "state", "state.json"),
      texts,
      members: { W: { name: "w", role: "writer", owns: ["src"] }, D: { name: "d", role: "writer", owns: ["docs"] } },
    });
    writeFileSync(join(repo, "src/a"), "2");
    const r = g({ REX_BLOCK: "W" }, "commit", "-qam", "w's src");
    assert.equal(r.status, 0, r.stderr);
    writeFileSync(join(repo, "src/a"), "3");
    assert.notEqual(g({ REX_BLOCK: "W" }, "stash").status, 0, "the writer's own stash is still refused");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the guard in a worktree of a bare repository leaves the other worktrees working", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "guard-")));
  try {
    const src = join(tmp, "src");
    execFileSync("git", ["init", "-q", "-b", "main", src]);
    execFileSync("git", ["-C", src, "commit", "-q", "--allow-empty", "-m", "i"], { env: { ...process.env, ...gitEnv } });
    execFileSync("git", ["clone", "-q", "--bare", src, join(tmp, "r.git")]);
    execFileSync("git", ["-C", join(tmp, "r.git"), "worktree", "add", "-q", join(tmp, "a")]);
    execFileSync("git", ["-C", join(tmp, "r.git"), "worktree", "add", "-q", "-b", "b", join(tmp, "b")]);
    const dir = installGuard({
      stateDir: join(tmp, "state"),
      checkout: join(tmp, "a"),
      effort: "t",
      state: join(tmp, "state", "state.json"),
      texts,
      members: { H: { name: "h", role: "helper", owns: [] } },
    });
    for (const wt of ["a", "b"]) assert.equal(spawnSync("git", ["-C", join(tmp, wt), "status", "-s"]).status, 0, wt + " still works");
    assert.equal(execFileSync("git", ["-C", join(tmp, "r.git"), "rev-parse", "--is-bare-repository"], { encoding: "utf8" }).trim(), "true");
    assert.equal(guardOf(join(tmp, "a")), dir);
    assert.equal(guardOf(join(tmp, "b")), null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the guard: per-worktree hooks refuse and report for the block running Git, then run the checkout's own hooks", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "guard-")));
  try {
    const repo = join(tmp, "r");
    const g = (env: Record<string, string>, ...args: string[]) =>
      spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, ...env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    mkdirSync(join(repo, "src"));
    mkdirSync(join(repo, "docs"));
    writeFileSync(join(repo, "src/a"), "1");
    writeFileSync(join(repo, "docs/b"), "1");
    writeFileSync(join(repo, ".git/hooks/post-commit"), "#!/bin/sh\necho ran >> \"$(git rev-parse --git-dir)/own-hook\"\n");
    chmodSync(join(repo, ".git/hooks/post-commit"), 0o755);
    g({}, "add", "-A");
    assert.equal(g({}, "commit", "-qm", "init").status, 0);
    const state = join(tmp, "state", "state.json");
    const dir = installGuard({
      stateDir: join(tmp, "state"),
      checkout: repo,
      effort: "t",
      state,
      texts,
      members: { W: { name: "w", role: "writer", owns: ["src"] }, H: { name: "h", role: "helper", owns: [] } },
    });
    assert.equal(guardOf(repo), dir);
    writeFileSync(join(repo, "src/a"), "2");
    writeFileSync(join(repo, "docs/b"), "2");
    g({}, "add", "-A");
    let r = g({ REX_BLOCK: "W" }, "commit", "-qm", "both");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /OUTSIDE w src docs\/b/);
    r = g({ REX_BLOCK: "W" }, "commit", "-qm", "both", "--no-verify");
    assert.notEqual(r.status, 0, "--no-verify does not get past the reference-transaction guard");
    r = g({ REX_BLOCK: "H" }, "commit", "-qm", "h");
    assert.match(r.stderr, /HELPER h/);
    r = g({ REX_BLOCK: "H" }, "stash");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /STASH w/);
    g({}, "restore", "--staged", "docs/b");
    assert.equal(g({ REX_BLOCK: "W" }, "commit", "-qm", "src").status, 0);
    r = g({ REX_BLOCK: "W" }, "switch", "-qc", "other");
    assert.equal(r.status, 0, "a switch cannot be refused");
    assert.match(r.stderr, /SWITCH main other/);
    assert.equal(g({}, "switch", "-q", "main").status, 0);
    assert.equal(g({}, "commit", "-qam", "human").status, 0, "a block not in the policy (the human) is not guarded");
    assert.equal(readFileSync(join(repo, ".git/own-hook"), "utf8"), "ran\nran\nran\n", "the checkout's own hooks still run");
    const log = readFileSync(join(tmp, "state", "actions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(log.map((a) => [a.name, a.what, a.refused]), [
      ["w", "outside", true],
      ["w", "outside", true],
      ["h", "commit", true],
      ["h", "stash", true],
      ["w", "switch", false],
    ]);
    assert.equal(removeGuard(dir), repo);
    assert.equal(guardOf(repo), null);
    assert.equal(spawnSync("git", ["-C", repo, "config", "--worktree", "--get", "core.hooksPath"]).status, 1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the block a queued burst follows hands its checkout over: a helper there, so the new writer is let in", () => {
  // burst --after: A wrote the whole checkout and was accepted; B starts there and takes it over.
  const saved = { A: { name: "a", role: "writer" as const, owns: [] } };
  const here = [{ id: "A", name: "a", role: "agent", spawn: { checkout_role: "writer" } }];
  assert.deepEqual(clashes(policyFor(saved, here), []).map((m) => m.name), ["a"], "without the hand-over it is refused");
  const pol = handOver(policyFor(saved, here), ["A"]);
  assert.deepEqual(clashes(pol, []), []);
  assert.deepEqual(pol.A, { name: "a", role: "helper", owns: [] });
  // The guard that follows refuses A's commits from then on.
  pol.B = { name: "b", role: "writer", owns: [] };
  assert.ok(needsGuard(pol));
  assert.match(commitVerdict({ member: pol.A, others: ["b"], checkout: "/w", texts: { guard_helper_commit: "{name} is a helper" } }, ["f"]).refuse!, /a is a helper/);
  // With no recorded parts (an older state), handed_to alone makes it a helper; the orchestrator never hands over.
  assert.equal(policyFor(undefined, [{ id: "A", name: "a", role: "agent", spawn: { handed_to: "b" } }]).A!.role, "helper");
  assert.equal(policyFor(undefined, [{ id: "O", name: "o", role: "orchestrator", spawn: { handed_to: "b" } }]).O!.role, "writer");
  assert.deepEqual(handOver({}, ["gone"]), {});
});
/** A repository with src/a and docs/b committed on main, and Git run there as a block. */
function fixture() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "guard-")));
  const repo = join(tmp, "r");
  const g = (env: NodeJS.ProcessEnv, ...args: string[]) =>
    spawnSync("git", args[0] === "-C" ? args : ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, ...env, ...gitEnv } });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  mkdirSync(join(repo, "src"));
  mkdirSync(join(repo, "docs"));
  writeFileSync(join(repo, "src/a"), "1");
  writeFileSync(join(repo, "docs/b"), "1");
  g({}, "add", "-A");
  g({}, "commit", "-qm", "init");
  const guard = (members: Parameters<typeof installGuard>[0]["members"], checkout = repo) =>
    installGuard({ stateDir: join(tmp, "state"), checkout, effort: "t", state: join(tmp, "state", "state.json"), texts, members });
  return { tmp, repo, g, guard, done: () => rmSync(tmp, { recursive: true, force: true }) };
}
const W = { name: "w", role: "writer" as const, owns: ["src"] };
const H = { name: "h", role: "helper" as const, owns: [] };

test("a worktree made while the main checkout is guarded is not judged by that guard, and keeps its own hooks when the guard goes", () => {
  const { tmp, repo, g, guard, done } = fixture();
  try {
    writeFileSync(join(repo, ".git/hooks/pre-commit"), '#!/bin/sh\necho ran >> "$(git rev-parse --absolute-git-dir)/own-hook"\n');
    chmodSync(join(repo, ".git/hooks/pre-commit"), 0o755);
    const dir = guard({ W, H });
    const wt = join(tmp, "wt"), other = join(tmp, "other");
    for (const [b, p] of [["one", wt], ["two", other]]) assert.equal(g({}, "worktree", "add", "-q", "-b", b!, p!, "HEAD").status, 0);
    const hooksPath = (p: string) => g({}, "-C", p, "config", "--worktree", "--get", "core.hooksPath").stdout.trim();
    assert.equal(hooksPath(wt), dir, "Git copied the main checkout's setting (git 2.36+)");
    assert.equal(guardOf(wt), null, "it is not the worktree's guard");
    const made = join(tmp, "made");
    assert.equal(g({}, "worktree", "add", "-q", "-b", "three", made, "HEAD").status, 0);
    dropInheritedGuard(made); // what rex-effort does for a worktree it makes
    assert.equal(hooksPath(made), "");
    let r = g({ REX_BLOCK: "H" }, "-C", wt, "commit", "-q", "--allow-empty", "-m", "in the worktree");
    assert.equal(r.status, 0, "the main checkout's helper is not a helper here: " + r.stderr);
    // A guard of the worktree's own takes over from the inherited one, and gives back the hooks from before both.
    const own = guard({ H }, other);
    assert.equal(guardOf(other), own);
    assert.equal(removeGuard(own), other);
    assert.equal(hooksPath(other), "");
    assert.equal(removeGuard(dir), repo);
    assert.equal(hooksPath(wt), "", "no worktree is left pointing at the deleted guard");
    assert.equal(g({}, "-C", wt, "commit", "-q", "--allow-empty", "-m", "after").status, 0);
    assert.equal(readFileSync(join(repo, ".git/worktrees/wt/own-hook"), "utf8"), "ran\nran\n", "its own pre-commit hook ran both times");
  } finally {
    done();
  }
});

test("a helper's rebase is refused before autostash, and a helper can abort a rebase that stopped", async () => {
  const { guardedGitEnv } = await import("./supervisor.ts");
  const { repo, g, guard, done } = fixture();
  try {
    g({}, "switch", "-qc", "up");
    writeFileSync(join(repo, "src/u"), "upstream");
    g({}, "add", "-A");
    g({}, "commit", "-qm", "upstream");
    g({}, "switch", "-q", "main");
    writeFileSync(join(repo, "src/a"), "mine");
    g({}, "commit", "-qam", "mine");
    const tip = g({}, "rev-parse", "HEAD").stdout.trim();
    guard({ W, H });
    writeFileSync(join(repo, "docs/b"), "someone's open edit");
    g({}, "add", "docs/b");
    writeFileSync(join(repo, "docs/b"), "another open edit");
    const index = g({}, "ls-files", "--stage").stdout;
    const status = "## main\nMM docs/b\n";
    const env = guardedGitEnv({ ...process.env, REX_BLOCK: "H", REX_EFFORT_NODE: process.execPath });
    for (const args of [["rebase", "--autostash", "up"], ["pull", "--rebase", "--autostash"]]) {
      const r = g(env, ...args);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /may not run git (rebase|pull)/);
      assert.equal(g({}, "status", "-sb").stdout, status);
      assert.equal(g({}, "ls-files", "--stage").stdout, index);
      assert.equal(readFileSync(join(repo, "docs/b"), "utf8"), "another open edit");
      assert.equal(g({}, "stash", "list").stdout, "");
    }
    g({}, "restore", "--staged", "docs/b");
    // A Git process outside the supervisor still stops at the first conflicting ref update.
    let r = g({ REX_BLOCK: "H" }, "rebase", "--autostash", "up");
    assert.notEqual(r.status, 0);
    r = g(env, "rebase", "--abort");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(g({}, "status", "-sb").stdout, "## main\n M docs/b\n");
    assert.equal(g({}, "rev-parse", "HEAD").stdout.trim(), tip);
  } finally {
    done();
  }
});

test("a writer's fast-forward to one upstream commit outside its area is reported, not refused halfway", () => {
  const { repo, g, guard, done } = fixture();
  try {
    g({}, "switch", "-qc", "up");
    writeFileSync(join(repo, "docs/b"), "upstream");
    g({}, "commit", "-qam", "upstream docs");
    g({}, "switch", "-q", "main");
    guard({ W, D: { name: "d", role: "writer", owns: ["docs"] } });
    const r = g({ REX_BLOCK: "W" }, "merge", "-q", "--ff-only", "up");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /MOVED refs\/heads\/main/);
    assert.equal(g({}, "status", "--porcelain").stdout, "");
    writeFileSync(join(repo, "docs/b"), "w's own");
    assert.match(g({ REX_BLOCK: "W" }, "commit", "-qam", "w in docs", "--no-verify").stderr, /OUTSIDE w src docs\/b/, "its own commit is still checked");
    writeFileSync(join(repo, "docs/b"), "upstream");
    writeFileSync(join(repo, "src/a"), "2");
    assert.equal(g({ REX_BLOCK: "W" }, "commit", "-qam", "w in src").status, 0);
    g({}, "switch", "-qc", "side", "HEAD~1");
    writeFileSync(join(repo, "docs/b"), "side");
    g({}, "commit", "-qam", "side docs");
    g({}, "switch", "-q", "main");
    assert.match(g({ REX_BLOCK: "W" }, "cherry-pick", "side").stderr, /OUTSIDE w src docs\/b/, "a cherry-pick makes a new commit: checked");
  } finally {
    done();
  }
});

test("the guard starts Node only for the refs it judges", () => {
  const { tmp, repo, g, guard, done } = fixture();
  try {
    const dir = guard({ W, H });
    assert.doesNotMatch(readFileSync(join(dir, "pre-commit"), "utf8"), /dirname|basename/, "no forks before $REX_BLOCK is looked at");
    const node = join(tmp, "node"), log = join(tmp, "node-log");
    writeFileSync(node, `#!/bin/sh\necho "$2" >> ${log}\n`);
    chmodSync(node, 0o755);
    const env = { REX_BLOCK: "W", REX_EFFORT_NODE: node };
    assert.equal(g(env, "update-ref", "refs/remotes/origin/x", "HEAD").status, 0);
    assert.equal(g(env, "update-ref", "refs/tags/x", "HEAD").status, 0);
    assert.equal(existsSync(log), false, "a remote-tracking ref or a tag does not start Node");
    assert.equal(g(env, "update-ref", "refs/heads/x", "HEAD").status, 0);
    assert.equal(readFileSync(log, "utf8"), "reference-transaction\n");
  } finally {
    done();
  }
});
