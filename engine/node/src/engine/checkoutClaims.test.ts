// EFT-309: one effort's abandon, merge-back and Sweep never reach a checkout another effort has.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

delete process.env.REX_BLOCK;
// Another effort's records live under the effort home: a temp one, set before the engine reads it.
const home = realpathSync(mkdtempSync(join(tmpdir(), "claims-home-")));
process.env.REX_EFFORT_HOME = home;
process.env.REX_EFFORT_STATE = join(home, "state");
const { starter } = await import("./burst.ts");
const { checkoutLines } = await import("./checkouts.ts");
const { abandon, catchUp, context, makeFork, mergeBack } = await import("./forks.ts");
const { markElsewhere, otherEffortClaims } = await import("./checkoutClaims.ts");
const { claimCheckout } = await import("./checkoutRuntime.ts");
const { loadState, updateState } = await import("./core.ts");
const { archiveEntry } = await import("./upkeep.ts");
test.after(() => rmSync(home, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const nobody = { claims: () => [], blocks: () => [] };

/** Effort A on a repository, and a worktree of it that A's records did not make (another effort's burst, say). */
function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "claims-")));
  const repo = join(dir, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  writeFileSync(join(repo, "a.txt"), "one\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "first");
  mkdirSync(join(dir, "state"));
  const cfg = { _path: join(dir, "a.json"), state: join(dir, "state", "state.json"), session: "", name: "a" };
  const conf: any = { ...starter, worktrees: join(dir, "wt") };
  const theirs = join(dir, "repo-b");
  git(repo, "worktree", "add", "-q", "-b", "b", theirs);
  writeFileSync(join(theirs, "wip.txt"), "their uncommitted work\n");
  const orchestrator = { id: "o", name: "orchestrator", role: "orchestrator", cwd: repo, state: "idle", spawn: {} };
  return { dir, repo, cfg, conf, theirs, orchestrator };
}

test("another effort's burst worktree is never this effort's orphan, and abandon by path refuses it (EFT-309)", async (t) => {
  const { dir, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const elsewhere = { claims: () => [{ path: theirs, effort: "b", what: "its burst qa" }], blocks: () => [] };
  const ctx = await context(cfg, conf, [orchestrator], elsewhere);
  const row = ctx.rows.find((r) => r.path === theirs)!;
  assert.equal(row.orphan, false);
  assert.deepEqual(row.elsewhere, { effort: "b", what: "its burst qa" });
  assert.match(checkoutLines([row]).join("\n"), /effort b's: its burst qa/);
  assert.doesNotMatch(checkoutLines([row]).join("\n"), /orphan|not made by Effort/);
  await assert.rejects(abandon(cfg, theirs, { force: true }, ctx), /not an orphan checkout of this effort: it belongs to effort b/);
  assert.ok(existsSync(join(theirs, "wip.txt")), "their worktree and its work stay");
});

test("a block of another Rex session in a worktree keeps it from being an orphan; abandon refuses it even with --force", async (t) => {
  const { dir, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let blocks: any[] = [];
  const elsewhere = { claims: () => [], blocks: () => blocks };
  // Nobody there when the Board was read: the row is an orphan. A block of another session starts there before abandon.
  const ctx = await context(cfg, conf, [orchestrator], elsewhere);
  assert.equal(ctx.rows.find((r) => r.path === theirs)!.orphan, true);
  blocks = [{ id: "q", name: "qa-x", cwd: join(theirs, "src"), effort: "b" }];
  await assert.rejects(abandon(cfg, theirs, { force: true }, ctx), /belongs to effort b \(qa-x works in it\)/);
  assert.ok(existsSync(join(theirs, "wip.txt")));
  const fresh = await context(cfg, conf, [orchestrator], elsewhere);
  assert.deepEqual([fresh.rows.find((r) => r.path === theirs)!.orphan, fresh.rows.find((r) => r.path === theirs)!.elsewhere?.effort], [false, "b"]);
});

test("when other efforts or Rex sessions cannot be read, nothing is an orphan and abandon by path changes nothing", async (t) => {
  const { dir, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const broken = { claims: () => { throw Error("unreadable"); }, blocks: () => { throw Error("no Rex"); } };
  const ctx = await context(cfg, conf, [orchestrator], broken);
  assert.equal(ctx.rows.find((r) => r.path === theirs)!.orphan, false);
  await assert.rejects(abandon(cfg, theirs, {}, ctx), /not an orphan checkout of this effort/);
  const onlyBlocks = await context(cfg, conf, [orchestrator], { claims: () => [], blocks: broken.blocks });
  assert.equal(onlyBlocks.rows.find((r) => r.path === theirs)!.orphan, false);
  assert.ok(existsSync(join(theirs, "wip.txt")));
});

test("a worktree nobody claims is still an orphan that abandon by path saves and removes", async (t) => {
  const { dir, repo, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ctx = await context(cfg, conf, [orchestrator], nobody);
  assert.equal(ctx.rows.find((r) => r.path === theirs)!.orphan, true);
  const r = await abandon(cfg, theirs, {}, ctx);
  assert.equal(r.saved, 1);
  assert.ok(!existsSync(theirs));
  assert.equal(git(repo, "show", "b:wip.txt"), "their uncommitted work");
});

test("this effort's own fork: abandon --force and merge-back leave it while another Rex session's block works there", async (t) => {
  const { dir, repo, cfg, conf, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = await makeFork(cfg, { name: "e", from: repo, bootstrap: null }, await context(cfg, conf, [orchestrator], nobody));
  const visitor = { claims: () => [], blocks: () => [{ id: "v", name: "visitor", cwd: f.path, effort: "b" }] };
  await assert.rejects(abandon(cfg, "e", { force: true }, await context(cfg, conf, [orchestrator], visitor)), /belongs to effort b \(visitor works in it\)/);
  assert.ok(existsSync(f.path));
  writeFileSync(join(f.path, "e.txt"), "e\n");
  git(f.path, "add", ".");
  git(f.path, "commit", "-qm", "e");
  const merged = await mergeBack(cfg, "e", {}, await context(cfg, conf, [orchestrator], visitor), { cwd: repo });
  assert.equal(merged.state, "merged");
  assert.match(merged.kept, /belongs to effort b \(visitor works in it\); sweep removes it later/);
  assert.ok(existsSync(f.path));
});

test("merge-back still records a merge done while a launch holds the fork's checkout, and only keeps the worktree", async (t) => {
  const { dir, repo, cfg, conf, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = await makeFork(cfg, { name: "l", from: repo, bootstrap: null }, await context(cfg, conf, [orchestrator], nobody));
  writeFileSync(join(f.path, "l.txt"), "l\n");
  git(f.path, "add", ".");
  git(f.path, "commit", "-qm", "l");
  const release = await claimCheckout(f.path);
  try {
    const merged = await mergeBack(cfg, "l", {}, await context(cfg, conf, [orchestrator], nobody), { cwd: repo });
    assert.equal(merged.state, "merged");
    assert.match(merged.kept, /Another launch is preparing .*; sweep removes it later/);
  } finally {
    release();
  }
  assert.ok(existsSync(f.path));
  assert.equal(git(repo, "show", "HEAD:l.txt"), "l");
  assert.ok(loadState(cfg).forks.l.merged, "the merge is recorded, so sweep knows the fork merged back");
});

test("other efforts' records claim their own checkout, bursts, closed blocks and forks, never this effort's", () => {
  const efforts = join(home, "efforts");
  mkdirSync(efforts, { recursive: true });
  const stateB = join(home, "b-state.json");
  writeFileSync(join(efforts, "b.json"), JSON.stringify({ session: "b", state: stateB, own_checkout: { path: "/w/repo-qa" } }));
  writeFileSync(stateB, JSON.stringify({
    spawned: { "block:1": { name: "lock", dir: "/w/repo-lock", branch: "lock", base_commit: "c" } },
    archived: { "block:2": { name: "done", cwd: "/w/repo-done", branch: "done" }, "block:3": { name: "made", cwd: "/w/repo-made/pkg", dir: "/w/repo-made", branch: "made" } },
    forks: { f: { name: "f", path: "/w/repo-f" }, g: { name: "g", path: "/w/repo-g", abandoned: { at: "x" } } },
  }));
  const stateA = join(home, "a-state.json");
  writeFileSync(join(efforts, "a.json"), JSON.stringify({ session: "a", state: stateA, own_checkout: { path: "/w/repo-a" } }));
  const claims = otherEffortClaims({ name: "a", state: stateA });
  const by = Object.fromEntries(claims.map((c) => [c.path, c.what]));
  assert.equal(by["/w/repo-qa"], "its own checkout");
  assert.equal(by["/w/repo-lock"], "its burst lock");
  assert.equal(by["/w/repo-done"], "its closed block done");
  assert.equal(by["/w/repo-made"], "its closed burst made");
  assert.equal(by["/w/repo-made/pkg"], "its closed block made");
  assert.deepEqual(claims.filter((c) => c.what.startsWith("its closed")).map((c) => [c.path, !!c.closed]),
    [["/w/repo-done", true], ["/w/repo-made", false], ["/w/repo-made/pkg", true]], "a closed burst that made it claims it; a block that only worked there is history");
  assert.equal(by["/w/repo-f"], "its fork f");
  assert.equal(by["/w/repo-g"], undefined, "an abandoned fork claims nothing");
  assert.equal(by["/w/repo-a"], undefined, "this effort's own records are not another's claim");
  assert.ok(claims.every((c) => c.effort === "b"));
  const rows: any[] = [
    { path: "/w/repo-lock", main: "/w/repo", kind: "worktree", by_effort: false, orphan: true },
    { path: "/w/repo-x", main: "/w/repo", kind: "worktree", by_effort: false, orphan: true },
  ];
  markElsewhere(rows, { claims: () => claims, blocks: () => [] });
  assert.deepEqual(rows.map((r) => [r.orphan, r.elsewhere?.effort ?? null]), [[false, "b"], [true, null]]);
  // A pinned folder inside a worktree claims that worktree (the Checkout policy pins a folder in it).
  const pinned = [{ path: "/w/repo-pin/pkg", effort: "b", what: "its pinned checkouts", covers: true }];
  const pin: any[] = [{ path: "/w/repo-pin", main: "/w/repo", kind: "worktree", by_effort: false, orphan: true }];
  markElsewhere(pin, { claims: () => pinned, blocks: () => [] });
  assert.deepEqual([pin[0].orphan, pin[0].elsewhere?.what], [false, "its pinned checkouts"]);
});

test("an effort still knows its own closed burst's worktree: listed as made by it, an orphan, abandoned by name (EFT-336)", async (t) => {
  const { dir, repo, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Sweep forgot the finished burst: only its archived entry remains. Older entries keep its folder and branch.
  updateState(cfg, (s) => { s.archived["block:b"] = { name: "two", role: "agent", cwd: theirs, branch: "b", closed_at: "x" }; });
  const ctx = await context(cfg, conf, [orchestrator], nobody);
  const row = ctx.rows.find((r) => r.path === theirs)!;
  assert.deepEqual([row.made_by, row.by_effort, row.orphan], ["two", true, true]);
  assert.doesNotMatch(checkoutLines([row]).join("\n"), /not made by Effort/);
  const r = await abandon(cfg, "two", {}, ctx);
  assert.equal(r.saved, 1);
  assert.ok(!existsSync(theirs));
  assert.equal(git(repo, "show", "b:wip.txt"), "their uncommitted work");
});

test("a closed folder or branch that moved on is not taken for the closed burst's worktree", async (t) => {
  const { dir, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  updateState(cfg, (s) => { s.archived["block:b"] = { name: "two", role: "agent", cwd: theirs, branch: "elsewhere", closed_at: "x" }; });
  const row = (await context(cfg, conf, [orchestrator], nobody)).rows.find((r) => r.path === theirs)!;
  assert.deepEqual([row.made_by, row.by_effort], [null, false]);
});

test("after Archive, with no block and no Rex session, the effort lists and abandons the worktrees it made (EFT-335)", async (t) => {
  const { dir, repo, cfg, conf, theirs } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base_commit = git(repo, "rev-parse", "HEAD");
  // Archive keeps the burst's record; the entry it writes now names the worktree the burst made.
  const entry = archiveEntry({ id: "block:b", name: "two", role: "agent" },
    { spawned: { "block:b": { name: "two", dir: theirs, branch: "b", base: "main", base_commit, parent_checkout: repo } }, transcripts: {} });
  assert.deepEqual([entry.dir, entry.base_commit, entry.base], [theirs, base_commit, "main"]);
  updateState(cfg, (s) => { s.archived["block:b"] = entry; s.closed = "2026-12-16T00:00:00Z"; });
  const ctx = await context(cfg, conf, [], nobody);
  const row = ctx.rows.find((r) => r.path === theirs)!;
  assert.deepEqual([row.made_by, row.by_effort, row.orphan, row.base], ["two", true, true, "main"]);
  const r = await abandon(cfg, "two", {}, ctx);
  assert.equal(r.branch, "b");
  assert.ok(!existsSync(theirs));
});

test("a closed --dir burst in another effort's worktree does not make it this effort's: abandon by name refuses it", async (t) => {
  const { dir, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The helper worked in B's worktree with --dir: its closed entry names the folder and branch, never that it made it.
  updateState(cfg, (s) => { s.archived["block:h"] = { name: "helper", role: "agent", cwd: theirs, branch: "b", closed_at: "x" }; });
  const claimed = { claims: () => [{ path: theirs, effort: "b", what: "its burst two" }], blocks: () => [] };
  const ctx = await context(cfg, conf, [orchestrator], claimed);
  const row = ctx.rows.find((r) => r.path === theirs)!;
  assert.deepEqual([row.by_effort, row.made_by, row.orphan, row.elsewhere?.effort], [false, null, false, "b"]);
  await assert.rejects(abandon(cfg, "helper", { force: true }, ctx), /no fork|helper/);
  // Even when the row still says so (read before B's claim appeared), the removal checks B's claim again.
  const stale = await context(cfg, conf, [orchestrator], nobody);
  assert.equal(stale.rows.find((r) => r.path === theirs)!.inferred, true);
  stale.elsewhere = claimed;
  await assert.rejects(abandon(cfg, "helper", { force: true }, stale), /belongs to effort b \(its burst two\)/);
  assert.ok(existsSync(join(theirs, "wip.txt")));
});

test("the closed burst that made a worktree keeps it, whatever order its --dir helper's entry was archived in", async (t) => {
  const { dir, repo, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base_commit = git(repo, "rev-parse", "HEAD");
  updateState(cfg, (s) => {
    s.archived["block:a"] = { name: "owner", role: "agent", cwd: theirs, dir: theirs, branch: "b", base: "main", base_commit, closed_at: "x" };
    s.archived["block:h"] = { name: "helper", role: "agent", cwd: theirs, branch: "b", closed_at: "y" };
  });
  const row = (await context(cfg, conf, [orchestrator], nobody)).rows.find((r) => r.path === theirs)!;
  assert.deepEqual([row.made_by, row.inferred, row.base], ["owner", undefined, "main"]);
});

test("a closed burst's worktree that another effort made again at the same path is that effort's: abandon by name refuses it", async (t) => {
  const { dir, repo, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base_commit = git(repo, "rev-parse", "HEAD");
  const closed = { name: "old", role: "agent", cwd: theirs, dir: theirs, base: "main", base_commit, closed_at: "x" };
  // On another branch: the closed record names a worktree that is gone, not the one at its path now.
  updateState(cfg, (s) => { s.archived["block:o"] = { ...closed, branch: "old" }; });
  let row = (await context(cfg, conf, [orchestrator], nobody)).rows.find((r) => r.path === theirs)!;
  assert.deepEqual([row.made_by, row.by_effort], [null, false]);
  await assert.rejects(abandon(cfg, "old", { force: true }, await context(cfg, conf, [orchestrator], nobody)), /old/);
  // On the same branch name: the other effort's live burst there wins over this effort's history.
  updateState(cfg, (s) => { s.archived["block:o"] = { ...closed, branch: "b" }; });
  const live = { claims: () => [{ path: theirs, effort: "b", what: "its burst two" }], blocks: () => [] };
  row = (await context(cfg, conf, [orchestrator], live)).rows.find((r) => r.path === theirs)!;
  assert.deepEqual([row.made_by, row.by_effort, row.closed, row.orphan, row.elsewhere?.effort], [null, false, undefined, false, "b"]);
  await assert.rejects(abandon(cfg, "old", { force: true }, await context(cfg, conf, [orchestrator], live)), /no fork|old/);
  // Read before that burst started, the row still says this effort's: the removal reads the claims again.
  const stale = await context(cfg, conf, [orchestrator], nobody);
  assert.deepEqual([stale.rows.find((r) => r.path === theirs)!.made_by, stale.rows.find((r) => r.path === theirs)!.closed], ["old", true]);
  stale.elsewhere = live;
  await assert.rejects(abandon(cfg, "old", { force: true }, stale), /belongs to effort b \(its burst two\)/);
  assert.ok(existsSync(join(theirs, "wip.txt")));
  // Another effort's closed block that worked there is history too: it does not take the worktree from the burst that made it.
  const history = { claims: () => [{ path: theirs, effort: "b", what: "its closed block h", closed: true }], blocks: () => [] };
  const ctx = await context(cfg, conf, [orchestrator], history);
  assert.deepEqual([ctx.rows.find((r) => r.path === theirs)!.made_by, ctx.rows.find((r) => r.path === theirs)!.elsewhere], ["old", undefined]);
  await abandon(cfg, "old", {}, ctx);
  assert.ok(!existsSync(theirs));
});

test("a burst name and path used again on another branch: the closed record on the worktree's branch now names it", async (t) => {
  const { dir, repo, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base_commit = git(repo, "rev-parse", "HEAD");
  const entry = { name: "two", role: "agent", cwd: theirs, dir: theirs, base: "main", base_commit };
  for (const order of [["block:new", "block:old"], ["block:old", "block:new"]]) {
    updateState(cfg, (s) => {
      s.archived = {};
      for (const id of order)
        s.archived[id] = id === "block:old" ? { ...entry, branch: "two-old", closed_at: "2026-12-01T00:00:00Z" } : { ...entry, branch: "b", closed_at: "2026-12-10T00:00:00Z" };
    });
    const row = (await context(cfg, conf, [orchestrator], nobody)).rows.find((r) => r.path === theirs)!;
    assert.deepEqual([row.made_by, row.by_effort, row.closed], ["two", true, true], order.join());
  }
  await abandon(cfg, "two", {}, await context(cfg, conf, [orchestrator], nobody));
  assert.ok(!existsSync(theirs));
});

test("two efforts' closed bursts that both made one path: neither can tell whose worktree is there, so neither removes it", async (t) => {
  const { dir, repo, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base_commit = git(repo, "rev-parse", "HEAD");
  updateState(cfg, (s) => { s.archived["block:o"] = { name: "old", role: "agent", cwd: theirs, dir: theirs, branch: "b", base: "main", base_commit, closed_at: "x" }; });
  const made = { claims: () => [{ path: theirs, effort: "b", what: "its closed burst two" }], blocks: () => [] };
  const row = (await context(cfg, conf, [orchestrator], made)).rows.find((r) => r.path === theirs)!;
  assert.deepEqual([row.made_by, row.by_effort, row.orphan, row.elsewhere?.what], [null, false, false, "its closed burst two"]);
  await assert.rejects(abandon(cfg, "old", { force: true }, await context(cfg, conf, [orchestrator], made)), /old/);
  const stale = await context(cfg, conf, [orchestrator], nobody);
  stale.elsewhere = made;
  await assert.rejects(abandon(cfg, "old", { force: true }, stale), /belongs to effort b \(its closed burst two\)/);
  assert.ok(existsSync(join(theirs, "wip.txt")));
});

test("catch-up takes a closed burst's base from its record, as the row shows it", async (t) => {
  const { dir, repo, cfg, conf, theirs, orchestrator } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base_commit = git(repo, "rev-parse", "HEAD");
  updateState(cfg, (s) => { s.archived["block:b"] = { name: "two", role: "agent", cwd: theirs, dir: theirs, branch: "b", base: "main", base_commit, closed_at: "x" }; });
  git(theirs, "add", "wip.txt");
  git(theirs, "commit", "-qm", "wip");
  writeFileSync(join(repo, "later.txt"), "main moved on\n");
  git(repo, "add", "later.txt");
  git(repo, "commit", "-qm", "later");
  const ctx = await context(cfg, conf, [orchestrator], nobody);
  assert.equal(ctx.rows.find((r) => r.path === theirs)!.base, "main");
  const r = await catchUp(cfg, theirs, {}, ctx);
  assert.equal(r.state, "caught up");
  assert.ok(existsSync(join(theirs, "later.txt")));
});

test("an archived effort's own checkout is a worktree it made: listed as an orphan, and abandon by path or name removes it (EFT-335)", async (t) => {
  const { dir, repo, cfg: base, conf, theirs } = setup();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = { ...base, orchestrator: "Orchestrator",
    own_checkout: { path: theirs, branch: "b", base: "main", base_commit: git(repo, "rev-parse", "HEAD"), parent_checkout: repo } };
  // While the effort lives, its orchestrator's checkout is never removed, whatever it holds.
  let row = (await context(cfg, conf, [], nobody)).rows.find((r) => r.path === theirs)!;
  assert.equal(row.own, true);
  await assert.rejects(abandon(cfg, theirs, { force: true }, await context(cfg, conf, [], nobody)), /not an orphan checkout/);
  await assert.rejects(abandon(cfg, "Orchestrator", { force: true }, await context(cfg, conf, [], nobody)), /Orchestrator/);
  // Archived: the orchestrator is gone for good, so the listing and abandon agree it can go.
  updateState(cfg, (s) => { s.closed = "2026-12-16T00:00:00Z"; });
  const ctx = await context(cfg, conf, [], nobody);
  row = ctx.rows.find((r) => r.path === theirs)!;
  assert.deepEqual([row.own, row.orphan, row.made_by, row.by_effort, row.closed], [undefined, true, "Orchestrator", true, true]);
  // Only while the worktree is still on its branch: a path used again on another branch is not the orchestrator's.
  const moved = { ...cfg, own_checkout: { ...cfg.own_checkout, branch: "gone" } };
  const other = (await context(moved, conf, [], nobody)).rows.find((r) => r.path === theirs)!;
  assert.deepEqual([other.made_by, other.by_effort, other.closed], [null, false, undefined]);
  await assert.rejects(abandon(moved, "Orchestrator", {}, await context(moved, conf, [], nobody)), /Orchestrator/);
  // As history, another effort's live record there still wins, read again at removal.
  const stale = await context(cfg, conf, [], nobody);
  stale.elsewhere = { claims: () => [{ path: theirs, effort: "c", what: "its burst x" }], blocks: () => [] };
  await assert.rejects(abandon(cfg, theirs, {}, stale), /belongs to effort c/);
  const r = await abandon(cfg, theirs, {}, ctx);
  assert.equal(r.branch ?? git(repo, "rev-parse", "--abbrev-ref", "b"), "b");
  assert.ok(!existsSync(theirs));
  assert.ok(git(repo, "log", "-1", "--format=%s", "b").length > 0, "its branch, with the uncommitted work committed, is kept");
});
