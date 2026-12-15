import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { archiveLeftovers, doneLine, effortNameTaken, leftoverLine } from "./archiveLeftovers.ts";

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { encoding: "utf8", stdio: "pipe" });

function fixture(t: { after: (fn: () => void) => void }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-archive-left-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, "origin.git"), repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  execFileSync("git", ["clone", "-q", origin, repo], { stdio: "pipe" });
  git(repo, "commit", "-q", "--allow-empty", "-m", "base");
  const lead = join(dir, "wt-lead"), burst = join(dir, "wt-qa-n"), fork = join(dir, "wt-fork");
  git(repo, "worktree", "add", "-q", "-b", "qa-throwaway", lead);
  git(repo, "worktree", "add", "-q", "-b", "qa-n", burst);
  git(repo, "worktree", "add", "-q", "-b", "try-x", fork);
  git(burst, "push", "-q", "origin", "qa-n");
  git(repo, "fetch", "-q", "origin");
  const config = join(dir, "qa-throwaway.json");
  writeFileSync(config, "{}");
  return { dir, repo, lead, burst, fork, config };
}

test("archive lists each worktree (burst or fork), local branch, pushed branch and the config it leaves", (t) => {
  const f = fixture(t);
  const cfg = { orchestrator: "Orchestrator", _path: f.config, own_checkout: { path: f.lead, branch: "qa-throwaway", parent_checkout: f.repo } };
  const st = {
    spawned: {
      b1: { name: "qa-n", dir: f.burst, base_commit: "abc", branch: "qa-n", parent_checkout: f.repo },
      // A pinned burst worked in a checkout it did not make; a swept one's worktree and branch are gone.
      b2: { name: "pinned", dir: f.repo, base_commit: "abc", branch: "main", pinned: true },
      b3: { name: "swept", dir: join(f.dir, "gone"), base_commit: "abc", branch: "swept", parent_checkout: f.repo },
      b4: { name: "helper", dir: f.repo, branch: "main" },
    },
    // A fork with no burst in it, and the same burst checkout recorded again as a fork.
    forks: { "try-x": { name: "try-x", path: f.fork, branch: "try-x", main: f.repo, backend: "git" }, "qa-n": { name: "qa-n", path: f.burst, branch: "qa-n", main: f.repo } },
  };
  assert.deepEqual(archiveLeftovers(cfg, st).map(leftoverLine), [
    `would keep worktree Orchestrator (${f.lead})`,
    `would keep worktree qa-n (${f.burst})`,
    `would keep worktree try-x (${f.fork})`,
    "would keep local branch qa-throwaway",
    "would keep local branch qa-n",
    "would keep remote branch origin/qa-n",
    "would keep local branch try-x",
    `would keep the effort config ${f.config}`,
  ]);
});

test("archive keeps nothing it can't find on disk", () => {
  assert.deepEqual(archiveLeftovers({ _path: "/nonexistent/x.json" }, { spawned: { b: { name: "x", dir: "/nonexistent/wt", base_commit: "a", branch: "x" } } }), []);
});

test("the archive result says what it did and what it kept", () => {
  assert.equal(doneLine("would close qa-n (agent)"), "close qa-n (agent)");
  assert.equal(doneLine("would keep remote branch origin/qa-n"), "kept remote branch origin/qa-n");
});

test("a new effort can't take an archived effort's name, and is told how to free it", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-archive-name-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, "state", "qa-throwaway", "state.json"), config = join(dir, "qa-throwaway.json");
  writeFileSync(config, JSON.stringify({ session: "qa-throwaway", state }));
  assert.equal(effortNameTaken("qa-throwaway", config), "an effort named qa-throwaway exists");
  execFileSync("mkdir", ["-p", join(dir, "state", "qa-throwaway")]);
  writeFileSync(state, JSON.stringify({ closed: "2026-12-15T12:00:00Z" }));
  const message = effortNameTaken("qa-throwaway", config);
  assert.match(message, /belongs to an archived effort/);
  assert.ok(message.includes(config) && message.includes(join(dir, "state", "qa-throwaway")), message);
});
