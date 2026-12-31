import "./fixtures/scratchHome.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadBurst, problems, starter } from "./burst.ts";
import {
  burstFlagClash,
  burstWrites,
  effortStart,
  forkRefusal,
  explicitChoice,
  freePinned,
  layoutText,
  makeEffortCheckout,
  planCheckout,
  policyOf,
  policyText,
  protectedCheckout,
  remoteDefault,
  removeEffortCheckout,
  verdict,
  type Layout,
} from "./checkoutPolicy.ts";

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=Fixture", "-c", "user.email=test@example.com", ...args], {
    encoding: "utf8",
    stdio: "pipe",
  }).trim();

/** A repository with an origin whose main is one commit ahead of the local checkout's HEAD. */
function fixture() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "policy-"))),
    origin = join(tmp, "origin.git"),
    repo = join(tmp, "app"),
    other = join(tmp, "other");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, repo], { stdio: "pipe" });
  git(repo, "commit", "--allow-empty", "-qm", "one");
  git(repo, "push", "-q", "origin", "HEAD:main");
  const local = git(repo, "rev-parse", "HEAD");
  execFileSync("git", ["clone", "-q", origin, other], { stdio: "pipe" });
  git(other, "commit", "--allow-empty", "-qm", "two");
  git(other, "push", "-q", "origin", "HEAD:main");
  const ahead = git(other, "rev-parse", "HEAD");
  return { tmp, repo, local, ahead, worktrees: join(tmp, "worktrees") };
}

const c = (policy: object = {}) => ({ ...structuredClone(starter), checkout_policy: { ...starter.checkout_policy, ...policy } });

test("policy defaults: automatic, main protected, no cap, nothing pinned; malformed values read as defaults", () => {
  assert.deepEqual(policyOf(starter), { mode: "automatic", max_checkouts: 0, protected: ["main"], pinned: [] });
  assert.deepEqual(policyOf({ checkout_policy: { mode: "bogus", max_checkouts: -2, pinned: ["~/p", 3] } }, "/h"), {
    mode: "automatic",
    max_checkouts: 0,
    protected: ["main"],
    pinned: ["/h/p"],
  });
  assert.deepEqual(policyOf({ checkout_policy: { protected: [] } }).protected, []);
  // EFT-257: only a whole number of 0 or more is a cap; anything else reads as the default and is a problem.
  for (const bad of [-1, 1.5, 1e20, "abc"]) {
    assert.equal(policyOf({ checkout_policy: { max_checkouts: bad } }).max_checkouts, 0, String(bad));
    assert.equal(problems({ ...c({ max_checkouts: bad }), _home: "/unused" })["checkout_policy.max_checkouts"], "expected a whole number 0 or more, 0 for no cap", String(bad));
  }
  for (const good of [0, 1, 40]) {
    assert.equal(policyOf({ checkout_policy: { max_checkouts: good } }).max_checkouts, good);
    assert.equal(problems({ ...c({ max_checkouts: good }), _home: "/unused" })["checkout_policy.max_checkouts"], undefined);
  }
  // A list given as one plain path (config set KEY ~/repo) is that one checkout, not the default.
  assert.deepEqual(policyOf({ checkout_policy: { protected: "~/b", pinned: "~/p" } }, "/h"), { mode: "automatic", max_checkouts: 0, protected: ["/h/b"], pinned: ["/h/p"] });
  // Commas as in Settings: "main" stays protected, never one path called "main, ~/b".
  assert.deepEqual(policyOf({ checkout_policy: { protected: "main, ~/b", pinned: " ~/p ,~/q," } }, "/h"), { mode: "automatic", max_checkouts: 0, protected: ["main", "/h/b"], pinned: ["/h/p", "/h/q"] });
  assert.deepEqual(policyOf({ checkout_policy: { protected: " " } }).protected, ["main"]);
  const bad = problems({ ...c({ protected: 5, pinned: ["a", 3] }), _home: "/unused" });
  assert.equal(bad["checkout_policy.protected"], "expected a list of checkout paths");
  assert.equal(bad["checkout_policy.pinned"], "expected a list of checkout paths");
  assert.equal(problems({ ...c({ protected: "~/b", pinned: [] }), _home: "/unused" })["checkout_policy.protected"], undefined);
  assert.equal(problems({ ...c({ mode: "sometimes" }), _home: "/unused" })["checkout_policy.mode"], "no mode 'sometimes'; modes: automatic, ask, manual");
});

test("an effort's own Checkout policy wins over the global one", () => {
  const home = mkdtempSync(join(tmpdir(), "policy-home-")),
    path = join(home, "burst.json");
  writeFileSync(path, JSON.stringify({ checkout_policy: { mode: "manual", max_checkouts: 2 } }));
  const conf = loadBurst({ burst: { checkout_policy: { mode: "ask" } } }, path);
  assert.deepEqual(policyOf(conf), { mode: "ask", max_checkouts: 2, protected: ["main"], pinned: [] });
  rmSync(home, { recursive: true, force: true });
});

test("an explicit checkout choice includes shared and fork choices, or a profile's own folder", () => {
  assert.equal(explicitChoice({}, {}), false);
  for (const a of [{ repo: "/r" }, { dir: "/d" }]) assert.equal(explicitChoice({}, a), true);
  for (const a of [{ in: "X" }, { fork: "Y" }, { as: "helper" }]) assert.equal(explicitChoice({}, a), true);
  assert.equal(explicitChoice({ dir: "~/.rex-effort/proofs" }, {}), true);
  assert.equal(explicitChoice({ place: "dir" }, {}), false);
});

test("verdict: protected first, then manual and ask without a choice, then the cap on new checkouts", () => {
  const base = { explicit: false, approved: false, writes: false, protectedTarget: false, newCheckout: true, inUse: 0 };
  const auto = policyOf(starter);
  assert.equal(verdict({ ...base, policy: auto }), null);
  assert.equal(verdict({ ...base, policy: auto, writes: true, protectedTarget: true, explicit: true }), "protected");
  assert.equal(verdict({ ...base, policy: auto, protectedTarget: true }), null, "a helper may read a protected checkout");
  assert.equal(verdict({ ...base, policy: { ...auto, mode: "manual" } }), "manual");
  assert.equal(verdict({ ...base, policy: { ...auto, mode: "manual" }, explicit: true }), null);
  assert.equal(verdict({ ...base, policy: { ...auto, mode: "ask" } }), "ask");
  assert.equal(verdict({ ...base, policy: { ...auto, mode: "ask" }, approved: true }), null);
  assert.equal(verdict({ ...base, policy: { ...auto, max_checkouts: 2 }, inUse: 2 }), "cap");
  assert.equal(verdict({ ...base, policy: { ...auto, max_checkouts: 2 }, inUse: 2, newCheckout: false }), null);
  assert.equal(protectedCheckout(auto, "/r", true), true);
  assert.equal(protectedCheckout(auto, "/r-wt", false), false);
  assert.equal(protectedCheckout({ ...auto, protected: ["/r-wt"] }, "/r-wt", false), true);
});

test("the orchestrator is told the policy, its rule, what is protected and the cap, all from texts", () => {
  const text = policyText(c({ mode: "ask", max_checkouts: 3 }));
  assert.match(text, /^Checkout policy: ask\. Before a burst that names no checkout, propose its layout/);
  assert.match(text, /Protected checkouts, where no burst may write: each repository's main checkout\./);
  assert.match(text, /At most 3 checkouts/);
  assert.doesNotMatch(policyText(starter), /At most/);
  const layout: Layout = { policy: "automatic", checkout: "/w/app-x", new: true, role: "writer", branch: "x", base: "origin/main", base_commit: "0123456789abcdef", others: [], pinned: false, approved: false, refused: null };
  assert.equal(layoutText(starter, layout, "X"), "X writes in a new worktree /w/app-x on a new branch x, from origin/main (0123456789)");
  assert.equal(layoutText(starter, { ...layout, new: false, role: "helper", others: ["A", "B"] }, "X"), "X works in /w/app-x as a helper, alongside A, B");
});

test("the default base is the latest remote default branch, fetched first; HEAD with no origin", () => {
  const f = fixture();
  try {
    assert.deepEqual(remoteDefault(f.repo, false), { ref: "origin/main", warning: "" });
    assert.equal(git(f.repo, "rev-parse", "origin/main"), f.local, "not fetched yet");
    remoteDefault(f.repo, true);
    assert.equal(git(f.repo, "rev-parse", "origin/main"), f.ahead);
    git(f.repo, "remote", "remove", "origin");
    assert.deepEqual(remoteDefault(f.repo, true), { ref: "HEAD", warning: "" });
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("a default branch renamed on the remote: the stale origin/HEAD is not trusted, a new effort still starts", async () => {
  const f = fixture();
  try {
    git(f.repo, "remote", "set-head", "origin", "main");
    git(join(f.tmp, "origin.git"), "branch", "-m", "main", "trunk");
    git(f.repo, "fetch", "-q", "--prune");
    assert.equal(git(f.repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"), "origin/main");
    assert.deepEqual(remoteDefault(f.repo, false), { ref: "HEAD", warning: "origin has no default branch fetched: starting from HEAD" });
    const plan = planCheckout({ c: c(), p: {}, a: {}, src: f.repo, useDir: false, blocks: [], spawned: {}, name: "B", worktrees: f.worktrees, fetch: false });
    assert.equal(plan.base_commit, f.local);
    assert.equal((await makeEffortCheckout(c(), f.repo, "Renamed", {}, f.worktrees))?.base_commit, f.local);
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("a submodule inside a protected main checkout is protected with it", () => {
  const f = fixture();
  try {
    git(f.repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", join(f.tmp, "other"), "sub");
    const plan = (dir: string, policy: object = {}) =>
      planCheckout({ c: c(policy), p: {}, a: { dir }, src: dir, useDir: true, blocks: [], spawned: {}, name: "B", worktrees: f.worktrees, fetch: false });
    assert.match(plan(join(f.repo, "sub")).refused!, /protected/);
    assert.match(plan(f.repo).refused!, /protected/);
    assert.equal(plan(join(f.repo, "sub"), { protected: [] }).refused, null);
    // The same submodule in a linked worktree is not in the main checkout.
    const wt = join(f.tmp, "wt");
    git(f.repo, "commit", "-qm", "sub");
    git(f.repo, "worktree", "add", "-q", "-b", "wt", wt);
    git(wt, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
    assert.equal(plan(join(wt, "sub")).refused, null);
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("planCheckout: a writer gets a new worktree from origin's latest; ask, manual, cap and protected refuse with the reason", () => {
  const f = fixture();
  const plan = (conf: object, o: object = {}) =>
    planCheckout({ c: conf, p: {}, a: {}, src: f.repo, useDir: false, blocks: [], spawned: {}, name: "BURST-1", worktrees: f.worktrees, fetch: true, ...o });
  try {
    const auto = plan(starter);
    assert.equal(auto.refused, null);
    assert.equal(auto.new, true);
    assert.equal(auto.role, "writer");
    assert.equal(auto.checkout, join(f.worktrees, "app-burst-1"));
    assert.equal(auto.base, "origin/main");
    assert.equal(auto.base_commit, f.ahead, "fetched before choosing the base");
    assert.equal(plan(c({ mode: "manual" })).base, "HEAD");
    assert.equal(plan(starter, { a: { base: "HEAD" } }).base_commit, f.local);

    assert.match(plan(c({ mode: "ask" })).refused!, /^Checkout policy ask refuses this burst: it needs the human's approval\. Proposed layout: BURST-1 writes in a new worktree .*app-burst-1 on a new branch burst-1, from origin\/main/);
    assert.equal(plan(c({ mode: "ask" }), { a: { approved: true } }).refused, null);
    assert.equal(plan(c({ mode: "ask" }), { a: { repo: f.repo } }).refused, null);
    assert.match(plan(c({ mode: "manual" })).refused!, /^Checkout policy manual refuses this burst: it names no checkout/);

    const busy = { blocks: [{ id: "b1", name: "A", role: "agent", cwd: "/w/a", top: "/w/a" }], spawned: { b1: { dir: "/w/a", base_commit: "x" } } };
    assert.match(plan(c({ max_checkouts: 1 }), busy).refused!, /1 checkouts made by bursts are in use, the most this policy allows \(1\)/);
    assert.equal(plan(c({ max_checkouts: 2 }), busy).refused, null);
    assert.equal(plan(c({ max_checkouts: 1 }), { ...busy, spawned: { b1: { ...busy.spawned.b1, pinned: true } } }).refused, null, "a pinned checkout was not made by a burst");

    const intoMain = plan(starter, { useDir: true, a: { dir: f.repo } });
    assert.match(intoMain.refused!, /is protected: no burst may write there/);
    const helper = planCheckout({ c: starter, p: { shared: true }, a: { dir: f.repo }, src: f.repo, useDir: true, blocks: [{ id: "o", name: "Orchestrator", role: "orchestrator", cwd: f.repo }], spawned: {}, name: "R", worktrees: f.worktrees, fetch: false });
    assert.equal(helper.refused, null);
    assert.equal(helper.role, "helper");
    assert.equal(helper.base_commit, f.local);
    assert.deepEqual(helper.others, ["Orchestrator"]);
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("planCheckout reuses a pinned checkout only when it is free in every session, clean and already in the base", () => {
  const f = fixture();
  try {
    const pinned = join(f.tmp, "pinned");
    git(f.repo, "worktree", "add", "-q", "-b", "pinned", pinned);
    const conf = c({ pinned: [pinned] });
    const plan = (o: object = {}) =>
      planCheckout({ c: conf, p: {}, a: {}, src: f.repo, useDir: false, blocks: [], spawned: {}, name: "B", worktrees: f.worktrees, fetch: false, ...o });
    const free = plan();
    assert.equal(free.useDir, true);
    assert.equal(free.pinned, true);
    assert.equal(free.checkout, pinned);
    assert.equal(free.role, "writer");
    // Its own branch from the base, never the branch the last block left there.
    assert.equal(free.branch, "b");
    assert.equal(free.base, "origin/main");
    assert.equal(free.base_commit, f.local);
    assert.equal(layoutText(conf, free, "B"), "B writes in the pinned checkout " + pinned + " on a new branch b, from origin/main (" + f.local.slice(0, 10) + ")");
    assert.equal(plan({ blocks: [{ id: "x", name: "X", role: "agent", cwd: pinned }] }).new, true);
    // A block of another effort's Rex session works there.
    assert.equal(plan({ elsewhere: () => [{ id: "y", name: "Y", cwd: join(pinned, "sub") }] }).new, true);
    assert.equal(plan({ elsewhere: () => [{ id: "y", name: "Y", cwd: f.repo }] }).pinned, true);
    // Left with uncommitted work.
    writeFileSync(join(pinned, "left.txt"), "x");
    assert.equal(plan().new, true);
    rmSync(join(pinned, "left.txt"));
    // Left on a branch with commits the base does not have (an open PR).
    git(pinned, "commit", "--allow-empty", "-qm", "feat-a");
    assert.equal(plan().new, true);
    // Once that PR merged, sweep frees it for the next burst: detached at the base, its branch deleted.
    assert.equal(freePinned(pinned, "pinned", git(pinned, "rev-parse", "HEAD")), "origin/main");
    assert.equal(plan().pinned, true);
    assert.throws(() => git(f.repo, "show-ref", "-q", "--verify", "refs/heads/pinned"));
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("planCheckout does not fetch for a burst the policy refuses whatever the layout", () => {
  const f = fixture();
  const plan = (conf: object, o: object = {}) =>
    planCheckout({ c: conf, p: {}, a: {}, src: f.repo, useDir: false, blocks: [], spawned: {}, name: "B", worktrees: f.worktrees, fetch: true, ...o });
  const busy = { blocks: [{ id: "b1", name: "A", role: "agent", cwd: "/w/a", top: "/w/a" }], spawned: { b1: { dir: "/w/a", base_commit: "x" } } };
  try {
    assert.ok(plan(c({ mode: "ask" })).refused);
    assert.ok(plan(c({ max_checkouts: 1 }), busy).refused);
    assert.equal(git(f.repo, "rev-parse", "origin/main"), f.local, "refused without a fetch");
    assert.equal(plan(c({ mode: "ask" }), { a: { approved: true } }).base_commit, f.ahead);
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("a new effort gets its own worktree from origin's latest unless in place; the main checkout is untouched", async () => {
  const f = fixture();
  try {
    const head = git(f.repo, "rev-parse", "HEAD");
    assert.equal((await makeEffortCheckout(starter, f.repo, "Pay-v2", { in_place: true }, f.worktrees)), null);
    assert.equal((await makeEffortCheckout(c({ mode: "ask" }), f.repo, "Pay-v2", {}, f.worktrees)), null);
    await assert.rejects(async () => (await makeEffortCheckout(starter, f.repo, "x", { in_place: true, base: "HEAD" }, f.worktrees)), /not both/);
    const own = (await makeEffortCheckout(starter, f.repo, "Pay-v2", {}, f.worktrees))!;
    assert.deepEqual(own, {
      path: join(f.worktrees, "app-pay-v2"),
      branch: "pay-v2",
      base: "origin/main",
      base_commit: f.ahead,
      parent_checkout: f.repo,
      main: f.repo,
    });
    assert.equal(git(f.repo, "rev-parse", "HEAD"), head);
    assert.equal(git(f.repo, "branch", "--show-current"), "main");
    await assert.rejects(async () => (await makeEffortCheckout(starter, f.repo, "Pay-v2", {}, f.worktrees)), /exists/);
    removeEffortCheckout(own);
    assert.equal(existsSync(own.path), false);
    assert.throws(() => git(f.repo, "rev-parse", "--verify", "refs/heads/pay-v2"));
    // --base gives an effort its own checkout under any policy.
    const based = (await makeEffortCheckout(c({ mode: "manual" }), f.repo, "fix", { base: "HEAD" }, f.worktrees))!;
    assert.equal(based.base_commit, head);
    const plain = join(f.tmp, "plain");
    mkdirSync(plain);
    assert.equal((await makeEffortCheckout(starter, plain, "p", {}, f.worktrees)), null);
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("a new effort named from a folder inside the repository starts in that folder of its own worktree", async () => {
  const f = fixture();
  try {
    const pkg = join(f.repo, "packages", "web");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "index.ts"), "");
    git(f.repo, "add", ".");
    git(f.repo, "commit", "-qm", "pkg");
    const own = (await makeEffortCheckout(starter, realpathSync(pkg), "mono", { base: "HEAD" }, f.worktrees))!;
    assert.equal(own.path, join(f.worktrees, "app-mono"));
    assert.equal(effortStart(own), join(own.path, "packages", "web"));
    // A folder the base does not have: the worktree's top.
    const bare = (await makeEffortCheckout(starter, realpathSync(pkg), "older", { base: "HEAD~1" }, f.worktrees))!;
    assert.equal(effortStart(bare), bare.path);
    const top = (await makeEffortCheckout(starter, f.repo, "top", { base: "HEAD" }, f.worktrees))!;
    assert.equal(effortStart(top), top.path);
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("--approved belongs to burst, not to switch", () => {
  const commands = JSON.parse(readFileSync(new URL("./commands.json", import.meta.url), "utf8"));
  const keys = (cmd: string) => commands[cmd].args.map((a: { key: string }) => a.key);
  assert.ok(keys("burst").includes("approved"));
  assert.ok(!keys("switch").includes("approved"));
});

test("burst flags from every workstream parse together, and two ways to name the checkout are refused", async () => {
  const { parse } = await import("./args.ts");
  const a = parse("burst", ["task", "--in", "/w", "--as", "writer", "--owns", "src/api,docs", "--owns", "web", "--holds", "db:x", "--approved", "--brief", "-"]);
  assert.deepEqual([a.in, a.as, a.owns, a.holds, a.approved, a.brief], ["/w", "writer", ["src/api,docs", "web"], "db:x", true, "-"]);
  assert.equal(burstFlagClash(a), null);
  assert.equal(parse("burst", ["t", "--fork"]).fork, true);
  assert.equal(parse("burst", ["t", "--fork=other", "--from-last-commit", "--until", "pr"]).fork, "other");
  assert.equal(burstFlagClash(parse("burst", ["t", "--fork", "--owns", "src"])), null);
  assert.equal(burstFlagClash(parse("burst", ["--replace", "old", "next", "--holds", "db:x"])), null);
  assert.equal(burstFlagClash(parse("burst", ["t", "--after", "A", "--owns", "src"])), null);
  assert.match(burstFlagClash(parse("burst", ["t", "--in", "/w", "--repo", "/r"]))!, /one of --in, --dir or --repo/);
  assert.match(burstFlagClash(parse("burst", ["t", "--fork", "--dir", "/w"]))!, /give --fork, or --dir, not both/);
  assert.match(burstFlagClash(parse("burst", ["t", "--fork", "--as", "helper"]))!, /drop --as helper/);
  assert.match(burstFlagClash(parse("burst", ["--replace", "old", "--fork"]))!, /drop --fork/);
  assert.match(burstFlagClash(parse("burst", ["--replace", "old", "--in", "/w"]))!, /drop --in/);
  assert.match(burstFlagClash(parse("burst", ["--replace", "old", "--after", "A"]))!, /use one of them/);
});

test("the policy takes a fork, --in, --as and --replace as an explicit choice, and judges the part the block will have", () => {
  const f = fixture();
  const orch = { id: "o", name: "Orchestrator", role: "orchestrator", cwd: f.repo };
  const plan = (conf: object, a: object, p: object = {}) =>
    planCheckout({ c: conf, p, a, src: f.repo, useDir: true, blocks: [orch], spawned: {}, name: "B", worktrees: f.worktrees, fetch: false });
  try {
    const side = join(f.tmp, "side");
    git(f.repo, "worktree", "add", "-q", "-b", "side", side);
    const manual = c({ mode: "manual" });
    for (const a of [{ in: side }, { fork: true, dir: side }, { dir: side, replaces: { id: "x", shared: false } }])
      assert.equal(planCheckout({ c: manual, p: {}, a, src: side, useDir: true, blocks: [], spawned: {}, name: "B", worktrees: f.worktrees, fetch: false }).refused, null, JSON.stringify(a));
    // The main checkout is protected from writers, whatever names it; a helper joins it.
    assert.match(plan(manual, { in: f.repo, as: "writer", owns: ["docs"] }).refused!, /is protected: no burst may write there/);
    assert.match(plan(starter, { in: f.repo }, { shared: true, ...{} }).role, /helper/);
    assert.match(plan(starter, { in: f.repo, as: "writer" }, { shared: true }).refused!, /is protected/, "--as writer overrides a shared profile");
    const helper = plan(manual, { in: f.repo, as: "helper" });
    assert.deepEqual([helper.refused, helper.role, helper.others], [null, "helper", ["Orchestrator"]]);
    // A replacement keeps the part its predecessor had, even where no new writer may start.
    // (Here the orchestrator writes docs and the predecessor wrote src: two writers' areas that do not overlap.)
    const split = { checkout_policy: { [f.repo]: { o: { name: "Orchestrator", role: "writer", owns: ["docs"] } } } };
    assert.equal(planCheckout({ c: starter, p: {}, a: { dir: f.repo, replaces: { id: "x", shared: false, owns: ["src"] } }, src: f.repo, useDir: true,
      blocks: [orch], spawned: {}, state: split, name: "B", worktrees: f.worktrees, fetch: false }).refused, null);
    assert.equal(plan(starter, { dir: f.repo, replaces: { id: "x", shared: true } }).role, "helper");
    assert.equal(burstWrites({ shared: true }, {}), false);
    assert.equal(burstWrites({}, { as: "helper" }), false);
    assert.equal(burstWrites({ shared: true }, { as: "writer" }), true);
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("burst --fork counts against the cap on checkouts before its fork is made", () => {
  const busy = [{ id: "b1", name: "A", role: "agent", cwd: "/w/a" }],
    spawned = { b1: { dir: "/w/a", base_commit: "x", fork: "A" } };
  assert.equal(forkRefusal(starter, busy, spawned, "B", "/w/b"), null);
  assert.equal(forkRefusal(c({ max_checkouts: 2 }), busy, spawned, "B", "/w/b"), null);
  assert.match(forkRefusal(c({ max_checkouts: 1 }), busy, spawned, "B", "/w/b")!, /^Checkout policy automatic refuses this burst: 1 checkouts made by bursts are in use, the most this policy allows \(1\)/);
  // Manual and ask do not refuse it: the fork is the checkout it names.
  assert.equal(forkRefusal(c({ mode: "manual" }), [], {}, "B", "/w/b"), null);
  assert.equal(forkRefusal(c({ mode: "ask" }), [], {}, "B", "/w/b"), null);
});

test("a new effort's own checkout gets the project's bootstrap, and is still undone when the effort does not start", async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.repo, ".gitignore"), ".env\n");
    git(f.repo, "add", ".gitignore");
    git(f.repo, "commit", "-qm", "ignore");
    git(f.repo, "push", "-q", "origin", "HEAD:refs/heads/side");
    writeFileSync(join(f.repo, ".env"), "KEY=1\n");
    const seen: string[] = [];
    const own = (await makeEffortCheckout(starter, f.repo, "boot", { base: "HEAD" }, f.worktrees, () => {}, (main) => (seen.push(main), { copy: [".env"], setup: "true" })))!;
    assert.deepEqual(seen, [f.repo]);
    assert.equal(readFileSync(join(own.path, ".env"), "utf8"), "KEY=1\n");
    assert.deepEqual([own.bootstrap!.copied, own.bootstrap!.passed], [[".env"], true]);
    // Only the bootstrap's copy is there: the untouched checkout and its branch go.
    removeEffortCheckout(own);
    assert.equal(existsSync(own.path), false);
    assert.throws(() => git(f.repo, "rev-parse", "--verify", "refs/heads/boot"));
    // Without a bootstrap an ignored file is someone's work: the checkout is kept.
    const kept = (await makeEffortCheckout(starter, f.repo, "keep", { base: "HEAD" }, f.worktrees))!;
    assert.equal(kept.bootstrap, undefined);
    writeFileSync(join(kept.path, ".env"), "mine\n");
    removeEffortCheckout(kept);
    assert.equal(existsSync(kept.path), true);
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("freePinned is upkeep: it frees a pinned checkout even when the block running sweep is only a helper there", async () => {
  const { installGuard } = await import("./ownership.ts");
  const f = fixture();
  const was = process.env.REX_BLOCK;
  try {
    const pinned = join(f.tmp, "pinned");
    git(f.repo, "fetch", "-q");
    git(f.repo, "worktree", "add", "-q", "-b", "work", pinned, "origin/main");
    const tip = git(pinned, "rev-parse", "HEAD");
    installGuard({
      stateDir: join(f.tmp, "state"),
      checkout: pinned,
      effort: "t",
      state: join(f.tmp, "state", "state.json"),
      texts: starter.texts,
      members: { O: { name: "Lead", role: "helper", owns: [] }, A: { name: "a", role: "writer", owns: [] } },
    });
    process.env.REX_BLOCK = "O";
    assert.equal(freePinned(pinned, "work", tip), "origin/main");
    assert.equal(git(pinned, "branch", "--show-current"), "");
    assert.throws(() => git(f.repo, "show-ref", "-q", "--verify", "refs/heads/work"));
  } finally {
    if (was === undefined) delete process.env.REX_BLOCK;
    else process.env.REX_BLOCK = was;
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("planCheckout refuses a second writer of a checkout's area, as burst does (EFT-288)", () => {
  const f = fixture();
  // The orchestrator's own worktree: not protected, and the orchestrator writes all of it.
  const wt = join(f.tmp, "orch");
  git(f.repo, "worktree", "add", "-q", "-b", "orch", wt);
  const lead = { id: "o", name: "Orchestrator", role: "orchestrator", cwd: wt };
  const plan = (o: { p?: object; a?: object; blocks?: object[]; state?: object } = {}) =>
    planCheckout({ c: starter, p: o.p ?? {}, a: { dir: wt, ...o.a }, src: wt, useDir: true, blocks: o.blocks ?? [lead], spawned: {},
      state: o.state, name: "B", worktrees: f.worktrees, fetch: false });
  try {
    const cli = plan();
    assert.equal(cli.refusal, "writer");
    assert.equal(cli.refused, "Checkout policy automatic refuses this burst: " + wt + " is already the checkout of Orchestrator, and Orchestrator " +
      "writes the whole checkout. Join it with --as helper (edits, no commits), give --owns an area no writer has, use --repo " + wt +
      " for a worktree of its own, or hand the writer role over with rex-effort writer.");
    // What the rule allows: a helper, an area no writer has, and the block a queued burst takes over from.
    assert.equal(plan({ p: { shared: true } }).refused, null);
    assert.equal(plan({ a: { as: "helper" } }).refused, null);
    const split = { checkout_policy: { [realpathSync(wt)]: { o: { name: "Orchestrator", role: "writer", owns: ["docs"] } } } };
    assert.equal(plan({ a: { owns: ["src"] }, state: split }).refused, null);
    assert.match(plan({ a: { owns: ["docs/api"] }, state: split }).refused!, /Orchestrator writes docs, which overlaps docs\/api/);
    const agent = { id: "a1", name: "A", role: "agent", cwd: wt };
    assert.equal(plan({ blocks: [agent], a: { takeover: ["a1"] }, state: { checkout_policy: { [realpathSync(wt)]: { a1: { name: "A", role: "writer", owns: [] } } } } }).refused, null);
    assert.equal(plan({ blocks: [agent], a: { replaces: { id: "a1" } } }).refused, null, "a replacement takes its predecessor's part");
    // Protected comes first: never allowed, whoever is there.
    assert.equal(planCheckout({ c: starter, p: {}, a: { dir: f.repo }, src: f.repo, useDir: true, blocks: [{ ...lead, cwd: f.repo }], spawned: {}, name: "B",
      worktrees: f.worktrees, fetch: false }).refusal, "protected");
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});

test("planCheckout refuses a burst name whose branch or worktree another burst already made (EFT-310)", () => {
  const f = fixture();
  const plan = (name: string, spawned: object = {}, o: object = {}) =>
    planCheckout({ c: starter, p: {}, a: {}, src: f.repo, useDir: false, blocks: [], spawned, name, worktrees: f.worktrees, fetch: false, ...o });
  try {
    // Burst "a." made app-a on branch a; "-a", "A" and "a" all slug to "a".
    const first = plan("a.");
    assert.equal(first.refused, null);
    assert.equal(first.branch, "a");
    git(f.repo, "worktree", "add", "-q", "-b", "a", first.checkout, "HEAD");
    const spawned = { b1: { name: "a.", dir: first.checkout, branch: "a" } };
    for (const name of ["-a", "A", "a"]) {
      const second = plan(name, spawned);
      assert.equal(second.checkout, first.checkout, name);
      assert.equal(
        second.refused,
        `${name} would make the worktree ${first.checkout}, which already exists (made by burst a.). Names that differ only in case, spaces or punctuation share a branch and worktree: name this burst differently, or Sweep the old one once its work is merged.`,
        name,
      );
    }
    // Ahead of a policy refusal: approving the layout would not make it startable.
    assert.match(plan("-a", spawned, { c: c({ mode: "ask" }) }).refused!, /^-a would make the worktree/);
    // The worktree removed but its branch kept: the branch is what is taken.
    git(f.repo, "worktree", "remove", first.checkout);
    assert.match(plan("-a", spawned).refused!, new RegExp(`^-a would make the branch a in ${f.repo}, which already exists \\(made by burst a\\.\\)`));
    assert.match(plan("-a").refused!, /^-a would make the branch a in .*, which already exists\. Names/, "no record: no owner named");
    // A distinct slug, or --branch for a free branch name, is fine.
    assert.equal(plan("b").refused, null);
    git(f.repo, "branch", "-q", "-D", "a");
    assert.equal(plan("-a", spawned).refused, null);
  } finally {
    rmSync(f.tmp, { recursive: true, force: true });
  }
});
