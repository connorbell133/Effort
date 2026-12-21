import { mock as credentialMock } from "node:test";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Bag } from "../../../../engine/node/src/engine/core.ts";
import type { EffortHome } from "../../../../packages/ui/src/shared/effort.ts";

const scratch = mkdtempSync(join(tmpdir(), "effort-model-test-"));
process.env.REX_EFFORT_HOME = join(scratch, "config");
process.env.REX_EFFORT_STATE = join(scratch, "state");
delete process.env.LINEAR_API_KEY;
// Imported only now: a static import would read the state directory before it is set above, and sweep's PR cache
// would be the real one (~/.local/state/rex-effort/.pr-cache).
const { linearCredential } = await import("../../../../engine/node/src/node/linearCredential.ts");
credentialMock.method(linearCredential, "read", async () => process.env.LINEAR_API_KEY);
const { acquireLock, actions, advanceWork, defaults, loadState, record, updateState, stateDir, workLockPath, workRound } = await import("../../../../engine/node/src/engine/core.ts");
assert.equal(stateDir, join(scratch, "state"));
const { collect, doctor, folder, held, home, mergeReady, role, roles, observeHostScreenSignals, patchBlocks, persistHostScreenSignals, signals, triage, unmet, handoff, handoffText, inbox, summary } =
  await import("../../../../engine/node/src/engine/model.ts");
const { closePlanned, archived, inside, sweep: runSweep, sweepable } = await import("../../../../engine/node/src/engine/upkeep.ts");
const { UpkeepPlan } = await import("../../../../engine/node/src/engine/upkeepPlan.ts");

async function sweep(cfg: Bag, d: Bag, dry = true, skip = new Set<string>(), got: Bag = {}) {
  const initial = new UpkeepPlan(cfg.state);
  const use = (_cfg: Bag, _sid: string | null, path: string, retired = new Set<string>()) => ({
    blocks: d.blocks.filter((b: Bag) => b.cwd && inside(path, b.cwd) && !retired.has(b.id)), queued: false,
  });
  await runSweep(cfg, d, initial, skip, got, () => d.blocks, use);
  if (dry) return initial.lines;
  const confirmed = new UpkeepPlan(cfg.state, initial.preview.resources);
  await runSweep(cfg, d, confirmed, skip, got, () => d.blocks, use);
  return confirmed.finish().lines;
}

async function closeEffort(cfg: Bag, d: Bag, dry = true) {
  const initial = new UpkeepPlan(cfg.state);
  await closePlanned(cfg, d, initial, () => d.blocks);
  if (dry) return initial.lines;
  const confirmed = new UpkeepPlan(cfg.state, initial.preview.resources);
  await closePlanned(cfg, d, confirmed, () => d.blocks);
  return confirmed.finish().lines;
}
const { effortKpis } = await import("@effort/ui/dashboard");
const cfg: Bag = {
  ...defaults,
  name: "fixture",
  session: "fixture",
  state: join(scratch, "state/fixture/state.json"),
  archive: join(scratch, "archive"),
  tickets_dir: join(scratch, "tickets"),
  tickets: ["DEV-1"],
  orchestrator: "Lead",
};
const base: Bag = {
  role: "agent",
  placed: true,
  state: "idle",
  wlabel: null,
  app: "claude-code",
  cwd: "",
  screen: "",
  screen_done: "",
  screen_ask: "",
  done: "",
  question: "",
  now: "looking",
  since: "2026-02-01T01:00:00Z",
  folder: "",
};
const blocks = (): Bag[] => [
  { ...base, id: "agent-1", name: "DEV-2" },
  { ...base, id: "orch-1", name: "Lead" },
];
const pr = (over: Bag = {}): Bag => ({
  repo: "owner/test",
  n: 5,
  url: "https://github.com/owner/test/pull/5",
  title: "first",
  state: "OPEN",
  draft: false,
  closed: null,
  branch: "feature",
  head: "1".repeat(40),
  updated: "2026-12-09T01:00:00Z",
  ci: "SUCCESS",
  review: "APPROVED",
  tickets: ["DEV-2"],
  rec: null,
  ...over,
});
before(() => {
  mkdirSync(cfg.tickets_dir, { recursive: true });
  writeFileSync(join(cfg.tickets_dir, "parent.md"), "# DEV-1 — Parent");
  writeFileSync(join(cfg.tickets_dir, "child.md"), "# DEV-2 — Child\nParent: DEV-1\n");
});
after(() => rmSync(scratch, { recursive: true, force: true }));

test("the Board resolves the recorder request from burst texts and honors an existing recorder override", async () => {
  const configured = {
    ...cfg,
    recorder: { setup: "self" },
    burst: { texts: { record_request: "FILM #{n} {worktree} {tickets}" } },
  };
  const options = { sid: "session:fixture", blocks: [], engine: null, prs: () => [] };
  assert.equal((await collect(configured, options)).recorder.request, configured.burst.texts.record_request);

  const request = "CAPTURE #{n} {worktree} {tickets}";
  const withOverride = { ...configured, recorder: { ...configured.recorder, request } };
  assert.equal((await collect(withOverride, options)).recorder.request, request);
});

test("board links PRs and tickets to their effort, recomputing signals on Rex events without another fetch", async () => {
  const rows = [pr(), pr({ n: 6, url: "other", draft: true, tickets: ["OTHER-123"] })];
  let fetches = 0;
  const d = await collect(cfg, {
    sid: "session:fixture",
    blocks: blocks(),
    engine: null,
    prs: () => {
      fetches++;
      return rows;
    },
  });
  const h = await home(cfg, d);
  assert.equal(h.orchestrator, "orch-1");
  assert.equal(h.prs[0].block, "agent-1");
  assert.deepEqual(
    h.inbox.map((r: Bag) => r.kind),
    ["merge"],
  );
  assert.deepEqual(
    h.tickets.map((r: Bag) => [r.id, r.parent, r.state]),
    [
      ["DEV-1", null, ""],
      ["DEV-2", "DEV-1", "review"],
    ],
  );
  assert.equal(h.prs[1].via, null);
  assert.deepEqual(h.prs.map((p: Bag) => p.draft), [false, true]);
  assert.equal(h.blocks.find((b: Bag) => b.id === "agent-1")?.prs[0]?.draft, false);
  assert.equal(rows[0].block, undefined);
  const fresh = blocks();
  fresh[0].screen_ask = "Can I proceed?";
  patchBlocks(cfg, d, fresh);
  assert.equal(d.asks[0].question, "Can I proceed?");
  assert.equal(d.prs[0].block, fresh[0]);
  assert.equal(fetches, 1);
});
test("Board completion survives merged and acknowledged DONE notifications, then clears on new work", async () => {
  const fixture = { ...cfg, name: "completion-fixture", state: join(scratch, "completion-fixture/state.json") };
  const worker = { ...base, id: "block:current", name: "DEV-2", state: "" };
  const signal = JSON.parse(record(fixture, "done", { by: worker.id, block: worker.id, text: "Current report" }));
  const read = async (prs: Bag[]) => await home(fixture, await collect(fixture, {
    sid: "session:fixture", blocks: [{ ...worker }], engine: null, prs: () => prs,
  })) as EffortHome;
  const merged = await read([pr({ state: "MERGED", closed: "2026-12-16T06:00:00Z" })]);
  assert.equal(merged.blocks[0].state, "");
  assert.equal(merged.inbox.some((item: Bag) => item.kind === "done"), false);
  assert.equal(merged.blocks[0].reported_done, true);
  assert.equal(effortKpis(merged).done, 1);
  updateState(fixture, st => { st.done_seen[worker.id] = signal.at; });
  const seen = await read([]);
  assert.equal(seen.inbox.some((item: Bag) => item.kind === "done"), false);
  assert.equal(seen.blocks[0].reported_done, true);
  assert.equal(effortKpis(seen).done, 1);
  updateState(fixture, st => { advanceWork(st, worker.id, new Date(Date.parse(signal.at) + 1000).toISOString()); });
  const current = await read([]);
  assert.equal(current.blocks[0].reported_done, false);
  assert.equal(effortKpis(current).done, 0);
  assert.equal(effortKpis(current).liveBursts, 1);
});

test("a command signal survives idle, then a send or a return to work consumes it", () => {
  const item = { by: "agent-1", action: "ask", at: "2026-01-01T00:00:00Z", text: "Choose a path" };
  const b = blocks()[0],
    st = loadState(cfg);
  signals(cfg, [b], st, false, [item]);
  assert.equal(b.ask, item.text);
  st.answered[b.id] = item.at;
  assert.deepEqual(triage(cfg, [b], st)[0], []);
  signals(cfg, [b], st, false, [item, { action: "send", block: b.id }]);
  assert.equal(b.ask, "");
  assert.equal(b.question, "");
  st.waited[b.id] = { at: item.at };
  signals(cfg, [{ ...b, state: "working" }], st, true, [item]);
  assert.equal(loadState(cfg).waited[b.id].over, true);
});
test("offline close previews preserve records, apply files dead bursts and final handoff stays readable", async () => {
  updateState(cfg, (st) => {
    st.spawned.missing = { name: "Old", task: "keep", branch: "topic", at: "2025-01-01T00:00:00Z" };
    st.transcripts.missing = { transcript_path: "/logs/old.jsonl", kind: "codex" };
  });
  const before = readFileSync(cfg.state, "utf8");
  const d = { sid: null, blocks: [] };
  const lines = await closeEffort(cfg, d, true);
  assert.ok(lines.includes("would file 1 burst whose block is already gone: Old"));
  assert.equal(readFileSync(cfg.state, "utf8"), before);
  await handoffText(cfg, { blocks: [], prs: [], asks: [] });
  await closeEffort(cfg, d, false);
  assert.equal(archived(cfg)[0].transcript, "/logs/old.jsonl");
  const saved = await handoff(cfg, false);
  assert.equal(saved.final, true);
  assert.match(saved.text, /# Handoff: fixture/);
  assert.match(saved.text, /implementation, investigation, reviews and fixes/);
  assert.match(saved.text, /recover or reassign/);
});
test("sweep previews and fetches an unborn Git repo without blocking other repos or stale holds", async () => {
  const { execFileSync } = await import("node:child_process");
  const { realpathSync } = await import("node:fs");
  const { gitCleanupState, observedGitHead } = await import("../../../../engine/node/src/engine/upkeepPlan.ts");
  const dir = realpathSync(mkdtempSync(join(scratch, "sweep-unborn-")));
  const unborn = join(dir, "a-unborn"), ready = join(dir, "z-ready"), upstream = join(dir, "upstream");
  const git = (path: string, ...args: string[]) =>
    execFileSync("git", ["-C", path, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (text: string) => {
    writeFileSync(join(upstream, "tracked.txt"), text);
    git(upstream, "add", "tracked.txt");
    git(upstream, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "commit", "-qm", text);
    return git(upstream, "rev-parse", "HEAD");
  };
  git(dir, "init", "-qb", "main", upstream);
  const before = commit("initial");
  git(dir, "clone", "-q", upstream, ready);
  const after = commit("updated");
  git(dir, "init", "-qb", "main", unborn);
  git(unborn, "remote", "add", "origin", upstream);
  writeFileSync(join(unborn, "draft.txt"), "first commit draft");
  const fixture: Bag = { ...cfg, name: "mixed", state: join(dir, "state", "state.json") };
  updateState(fixture, st => {
    st.spawned["block:old"] = { name: "Old", dir: unborn };
    st.holds["block:orphan"] = ["db:old"];
  });
  const d = { sid: null, blocks: [{ id: "block:lead", name: "Lead", cwd: ready, state: "idle" }], retire: [] };
  const readSession = () => d.blocks;
  const readUse = () => ({ blocks: d.blocks, queued: false });
  const preview = new UpkeepPlan(fixture.state);
  await runSweep(fixture, d, preview, undefined, {}, readSession, readUse);
  for (const label of [unborn, ready, "Old", "block:orphan"])
    assert.ok(preview.preview.resources.some(resource => resource.label === label), label);
  assert.equal(git(ready, "rev-parse", "origin/main"), before);
  assert.deepEqual(loadState(fixture).holds["block:orphan"], ["db:old"]);

  const confirmed = new UpkeepPlan(fixture.state, preview.preview.resources);
  await runSweep(fixture, d, confirmed, undefined, {}, readSession, readUse);
  const result = confirmed.finish();
  for (const label of [unborn, ready, "Old", "block:orphan"])
    assert.ok(result.resources.some(resource => resource.label === label && resource.status === "applied"), label);
  assert.equal(git(unborn, "rev-parse", "origin/main"), after);
  assert.equal(observedGitHead(unborn), "(initial)");
  assert.throws(() => gitCleanupState(unborn));
  assert.equal(readFileSync(join(unborn, "draft.txt"), "utf8"), "first commit draft");
  assert.equal(git(ready, "rev-parse", "HEAD"), after);
  const state = loadState(fixture);
  assert.equal(state.spawned["block:old"], undefined);
  assert.equal(state.holds["block:orphan"], undefined);
});

test("archive observes an unborn Git checkout, retains its files, and restores its hooks", async () => {
  const { execFileSync } = await import("node:child_process");
  const { realpathSync } = await import("node:fs");
  const { installGuard } = await import("../../../../engine/node/src/engine/ownership.ts");
  const { gitCleanupState } = await import("../../../../engine/node/src/engine/upkeepPlan.ts");
  const checkout = realpathSync(mkdtempSync(join(scratch, "unborn-checkout-")));
  const stateDir = join(scratch, "unborn-effort");
  const fixture: Bag = { ...cfg, name: "unborn", state: join(stateDir, "state.json") };
  const work = join(checkout, "work.txt");
  const originalHooks = join(checkout, "own-hooks");
  const git = (...args: string[]) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" }).trim();
  git("init", "-qb", "main");
  git("config", "extensions.worktreeConfig", "true");
  git("config", "--worktree", "core.hooksPath", originalHooks);
  writeFileSync(work, "uncommitted work");
  const members = {
    "block:old": { name: "Old", role: "writer" as const, owns: ["src"] },
    "block:helper": { name: "Helper", role: "helper" as const, owns: [] },
  };
  updateState(fixture, st => {
    st.spawned["block:old"] = { name: "Old", dir: checkout };
    st.checkout_policy = { [checkout]: members };
  });
  const guard = installGuard({ stateDir, checkout, effort: fixture.name, state: fixture.state, texts: defaults.texts, members });
  const d = { sid: null, blocks: [] };

  const preview = new UpkeepPlan(fixture.state);
  await closePlanned(fixture, d, preview, () => []);
  assert.ok(preview.lines.some(line => line.includes("?? work.txt")));
  assert.ok(preview.lines.some(line => line.includes("would put back the Git hooks")));
  writeFileSync(work, "new uncommitted work");
  const stale = new UpkeepPlan(fixture.state, preview.preview.resources);
  await closePlanned(fixture, d, stale, () => []);
  assert.ok(stale.finish().resources.some(item => item.status === "stale"));
  assert.equal(loadState(fixture).closed, undefined);
  assert.equal(git("config", "--worktree", "--get", "core.hooksPath"), guard);

  const applied = await closeEffort(fixture, d, false);
  assert.ok(applied.some(line => line.includes("put back the Git hooks")));
  assert.ok(loadState(fixture).closed);
  assert.equal(loadState(fixture).archived["block:old"].cwd, checkout);
  assert.equal(git("config", "--worktree", "--get", "core.hooksPath"), originalHooks);
  assert.equal(readFileSync(work, "utf8"), "new uncommitted work");
  assert.throws(() => gitCleanupState(checkout), /HEAD|single revision/);
});
test("archive flags unchecked live jj edits and sweep leaves the surrounding Git checkout alone", async () => {
  const root = join(scratch, "outer"), inner = join(root, "workspace");
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(join(inner, ".jj/repo"), { recursive: true });
  const fixture = { ...cfg, state: join(scratch, "jj/state.json") };
  mkdirSync(join(inner, "sub"));
  const lead = { id: "lead", role: "orchestrator", name: "Lead", cwd: join(inner, "sub") };
  const preview = await closeEffort(fixture, { sid: "isolated", blocks: [lead] });
  assert.ok(preview.some(line => line.includes("Live changes unchecked in jj workspace Lead")));
  updateState(fixture, (st) => { st.spawned.worker = { name: "jj worker", dir: inner }; });
  const board = { sid: null, retire: [], blocks: [{ id: "worker", name: "jj worker", cwd: inner }] };
  const shared = await closeEffort(fixture, { ...board, blocks: [lead, ...board.blocks] });
  assert.equal(shared.filter(line => line.includes("Live changes unchecked in jj workspace")).length, 1);
  assert.deepEqual(await sweep(fixture, board, false), []);
});

test("sweep never removes another effort's merged worktree or its branch: that effort's records claim it (EFT-309)", async () => {
  const { execFileSync } = await import("node:child_process");
  const { chmodSync, existsSync, realpathSync } = await import("node:fs");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "sweep-theirs-"))),
    repo = join(tmp, "app"), theirs = join(tmp, "theirs"), bin = join(tmp, "bin");
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=Fixture", "-c", "user.email=test@example.com", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  const env = { PATH: process.env.PATH, GIT_ALLOW_PROTOCOL: process.env.GIT_ALLOW_PROTOCOL };
  const other = join(process.env.REX_EFFORT_HOME!, "efforts", "other.json");
  try {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(tmp, "origin.git")]);
    execFileSync("git", ["clone", "-q", join(tmp, "origin.git"), repo], { stdio: "pipe" });
    git(repo, "commit", "--allow-empty", "-qm", "one");
    git(repo, "push", "-q", "origin", "HEAD:main");
    git(repo, "worktree", "add", "-q", "-b", "feat", theirs);
    const tip = git(theirs, "rev-parse", "HEAD");
    git(repo, "remote", "set-url", "origin", "https://github.com/owner/theirs.git");
    process.env.GIT_ALLOW_PROTOCOL = "file";
    mkdirSync(bin);
    const node = { id: "P1", number: 7, url: "https://github.com/owner/theirs/pull/7", title: "feat", headRefName: "feat", state: "MERGED", isDraft: false, closedAt: null, updatedAt: "2026-12-09T01:00:00Z", headRefOid: tip, repository: { nameWithOwner: "owner/theirs" } };
    writeFileSync(
      join(bin, "gh"),
      `#!${process.execPath}
const open=process.argv.some(a=>a.startsWith('query=')&&a.includes('reviewDecision'))
console.log(JSON.stringify([{data:{search:{nodes:open?[]:[${JSON.stringify(node)}]}}}]))`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    process.env.PATH = bin + ":" + env.PATH;
    // Another effort's burst made the worktree; its block closed, so no Rex session shows anyone in it.
    const otherState = join(scratch, "sweep-theirs/other-state.json");
    mkdirSync(join(scratch, "sweep-theirs"), { recursive: true });
    writeFileSync(otherState, JSON.stringify({ spawned: { "block:b": { name: "qa", dir: theirs, branch: "feat", base_commit: tip } } }));
    mkdirSync(join(process.env.REX_EFFORT_HOME!, "efforts"), { recursive: true });
    writeFileSync(other, JSON.stringify({ session: "other", state: otherState }));
    const fixture = { ...cfg, state: join(scratch, "sweep-theirs/state.json") };
    const got: Bag = {};
    await sweep(fixture, { sid: null, retire: [], blocks: [{ id: "lead", name: "Lead", cwd: repo }] }, false, new Set(), got);
    assert.deepEqual(got.removed ?? [], []);
    assert.match(got.kept.find((k: Bag) => k.path === theirs).reason, /it belongs to effort other \(its burst qa\)/);
    assert.ok(existsSync(theirs));
    assert.equal(git(repo, "rev-parse", "refs/heads/feat"), tip);
  } finally {
    Object.assign(process.env, env);
    if (env.GIT_ALLOW_PROTOCOL === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
    rmSync(other, { force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("sweep keeps a pinned checkout, named by a folder inside it: detached at the base, its merged branch deleted", async () => {
  const { execFileSync } = await import("node:child_process");
  const { chmodSync, existsSync, realpathSync } = await import("node:fs");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "sweep-pin-"))),
    repo = join(tmp, "app"), pin = join(tmp, "pin"), bin = join(tmp, "bin");
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=Fixture", "-c", "user.email=test@example.com", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  const env = { PATH: process.env.PATH, GIT_ALLOW_PROTOCOL: process.env.GIT_ALLOW_PROTOCOL };
  try {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(tmp, "origin.git")]);
    execFileSync("git", ["clone", "-q", join(tmp, "origin.git"), repo], { stdio: "pipe" });
    git(repo, "commit", "--allow-empty", "-qm", "one");
    git(repo, "push", "-q", "origin", "HEAD:main");
    git(repo, "worktree", "add", "-q", "-b", "feat", pin);
    mkdirSync(join(pin, "pkg"));
    const tip = git(pin, "rev-parse", "HEAD");
    // GitHub's own name for the repository, never reached: sweep's fetch fails at once and is reported.
    git(repo, "remote", "set-url", "origin", "https://github.com/owner/r.git");
    process.env.GIT_ALLOW_PROTOCOL = "file";
    mkdirSync(bin);
    const node = { id: "P1", number: 7, url: "https://github.com/owner/r/pull/7", title: "feat", headRefName: "feat", state: "MERGED", isDraft: false, closedAt: null, updatedAt: "2026-12-09T01:00:00Z", headRefOid: tip, repository: { nameWithOwner: "owner/r" } };
    writeFileSync(
      join(bin, "gh"),
      `#!${process.execPath}
const open=process.argv.some(a=>a.startsWith('query=')&&a.includes('reviewDecision'))
console.log(JSON.stringify([{data:{search:{nodes:open?[]:[${JSON.stringify(node)}]}}}]))`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    process.env.PATH = bin + ":" + env.PATH;
    const fixture = { ...cfg, state: join(scratch, "sweep-pin/state.json"), burst: { checkout_policy: { pinned: [join(pin, "pkg")] } } };
    const got: Bag = {};
    await sweep(fixture, { sid: null, retire: [], blocks: [{ id: "lead", name: "Lead", cwd: repo }] }, false, new Set(), got);
    assert.deepEqual(got.removed, []);
    assert.match(got.kept[0].reason, /^pinned: detach it at the base and delete branch feat \(#7 merged\)/);
    assert.ok(existsSync(pin));
    assert.equal(git(pin, "branch", "--show-current"), "");
    assert.equal(git(pin, "rev-parse", "HEAD"), tip);
    assert.throws(() => git(repo, "show-ref", "-q", "--verify", "refs/heads/feat"));
  } finally {
    Object.assign(process.env, env);
    if (env.GIT_ALLOW_PROTOCOL === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("sweep protects checked-out blocks, dirty worktrees, and unpublished commits", () => {
  assert.match(sweepable(true, "", ["busy", "busy"])!, /^busy still works/);
  assert.match(sweepable(true, "?? a", [])!, /uncommitted/);
  assert.match(sweepable(false, "", [])!, /not in the merged PR/);
  assert.equal(sweepable(true, "", []), null);
});

test("sweep pulls a shared main checkout even when the orchestrator running it is a helper there", async () => {
  const { installGuard } = await import("../../../../engine/node/src/engine/ownership.ts");
  const { execFileSync } = await import("node:child_process");
  const { realpathSync } = await import("node:fs");
  const tmp = realpathSync(mkdtempSync(join(scratch, "sweep-")));
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env }).trim();
  const up = join(tmp, "up"), main = join(tmp, "main");
  execFileSync("git", ["init", "-q", "-b", "main", up]);
  writeFileSync(join(up, "f"), "1");
  git(up, "add", "-A");
  git(up, "commit", "-qm", "init");
  execFileSync("git", ["clone", "-q", up, main]);
  writeFileSync(join(up, "f"), "2");
  writeFileSync(join(up, "g"), "new");
  git(up, "add", "-A");
  git(up, "commit", "-qm", "upstream");
  installGuard({
    stateDir: join(tmp, "state"),
    checkout: main,
    effort: "t",
    state: join(tmp, "state", "state.json"),
    texts: { ...defaults.texts },
    members: { O: { name: "Lead", role: "helper", owns: [] }, A: { name: "wa", role: "writer", owns: [] } },
  });
  const fixture = { ...cfg, state: join(tmp, "effort/state.json") };
  const was = process.env.REX_BLOCK;
  process.env.REX_BLOCK = "O";
  try {
    const out = await sweep(fixture, { sid: null, retire: [], blocks: [{ id: "O", name: "Lead", cwd: main }] }, false);
    assert.ok(out.some((l) => l.includes("is up to date")), out.join("\n"));
  } finally {
    if (was === undefined) delete process.env.REX_BLOCK;
    else process.env.REX_BLOCK = was;
  }
  assert.equal(git(main, "rev-parse", "HEAD"), git(up, "rev-parse", "HEAD"));
  assert.equal(git(main, "status", "--porcelain"), "", "nothing of upstream is left staged");
});

test("portfolio activity projects working and completion candidates from collected blocks", () => {
  const lead = { ...base, id: "lead", name: "Lead", role: "orchestrator", state: "working" };
  const burst = { ...base, id: "nested", name: "Check", spawn: { profile: "ui", parent: "idle" } };
  const done = { ...burst, id: "reported", done: "Ready" };
  const d = { asks: [], merge: [], done: [done], agent_blocks: [lead],
    blocks: [lead, burst, done, { ...burst, id: "finished", state: "done" },
      { ...burst, id: "manual", state: "working", spawn: {} }, { ...lead, id: "shell", role: "shell" }] };
  assert.deepEqual(summary(cfg, true, d).activity, [
    { id: "lead", name: "Lead", role: "orchestrator", state: "working", profile: null, since: base.since },
    { id: "reported", name: "Check", role: "agent", state: "idle", profile: "ui", since: base.since },
    { id: "finished", name: "Check", role: "agent", state: "done", profile: "ui", since: base.since },
  ]);
  assert.equal(summary(cfg, true).activity, null);
});

test("a timestamped DONE report remains in the inbox without raising needs_you", () => {
  const d = { asks: [], done: [{ id: "b", name: "burst", done: "Ready", signal: { at: base.since } }], merge: [], blocks: [], agent_blocks: [] };
  assert.equal(inbox(d)[0]?.at, base.since);
  const s = summary(cfg, true, d);
  assert.equal(s.needs_you, 0);
  assert.equal(s.inbox[0].text, "Ready");
});

test("an ask for Codex's hooks prompt carries its choices into the inbox", () => {
  const prompt = { kind: "codex-hooks", text: "Codex wants you to trust 2 new or changed hooks before it goes on.", choices: [] };
  const b = { id: "block:c", name: "cli", question: prompt.text, prompt, since: base.since };
  const d = { asks: [b, { ...b, id: "block:o", question: "Which origin?" }], done: [], merge: [], blocks: [], agent_blocks: [] };
  const [hooks, other] = inbox(d);
  assert.deepEqual([hooks.text, hooks.prompt], [prompt.text, prompt]);
  assert.equal(other.prompt, undefined, "an ask signal over it is a question of its own");
});

test("a merge item while PR status is stale says when it was last ready and is not counted", () => {
  const d = { asks: [], done: [], merge: [pr()], blocks: [], agent_blocks: [], prs_stale: null as string | null, prs_at: 1_800_000_000 };
  assert.equal("confirmed_at" in inbox(d)[0], false);
  assert.equal(summary(cfg, true, d).needs_you, 1);
  d.prs_stale = "PRs from 12m ago: boom";
  assert.equal(inbox(d)[0].confirmed_at, new Date(1_800_000_000_000).toISOString());
  assert.equal(summary(cfg, true, d).needs_you, 0);
  assert.equal(inbox({ ...d, prs_at: null })[0].confirmed_at, null);
});

test("a screen completion keeps its generation across read-only refreshes and recording", () => {
  const fixture = { ...cfg, state: join(scratch, "screen-done/state.json") };
  const report = (text: string, write = false, since: string | null = null) => {
    const b = { ...blocks()[0], screen_done: text, since };
    signals(fixture, [b], loadState(fixture), write);
    return inbox({ asks: [], done: [b], merge: [] })[0];
  };
  const first = report("Ready");
  assert.ok(first.generation);
  assert.equal(report("Ready", false, base.since).generation, first.generation);
  assert.equal(report("Ready", true).generation, first.generation);
  assert.equal(report("Ready").generation, first.generation);
  const next = report("Revised", true);
  assert.notEqual(next.generation, first.generation);
  assert.notEqual(report("Ready").generation, first.generation);
});

test("overlapping stale screen observations append one logical done and ask", () => {
  const fixture = { ...cfg, state: join(scratch, "stale-marker/state.json") };
  const snapshot = (): Bag => ({ ...blocks()[0], screen_done: "Complete", screen_ask: "Can I continue?" });
  const first = snapshot(), second = snapshot();
  const state = loadState(fixture);
  signals(fixture, [first], state, true, []);
  signals(fixture, [second], state, true, []);
  assert.deepEqual(actions(fixture, null).map(row => row.action), ["done", "ask"]);
  assert.equal(first.signal.at, second.signal.at);
  assert.equal(workRound(loadState(fixture), first.id).number, 1);
});

test("an intervening reject suppresses a marker until a fresh screen clears it", async () => {
  const fixture = { ...cfg, state: join(scratch, "superseded-marker/state.json") };
  const agent: Bag = { ...blocks()[0], screen_done: "Complete" };
  const reject = { block: agent.id, by: "reviewer", text: "Fix the report", at: "2026-01-01T00:00:00.000Z" };
  const signal = new AbortController().signal;
  const suppressed = new Map();
  const capture = (row: Bag = agent) => observeHostScreenSignals(fixture, [row]);
  const persist = (captured: ReturnType<typeof capture>) => persistHostScreenSignals(fixture, captured, [agent], suppressed, signal);
  const completions = () => actions(fixture, null).filter(row => row.action === "done").map(row => row.text);

  record(fixture, "reject", reject);
  const release = (await acquireLock(workLockPath(fixture, agent.id)))!;
  const pending = persist(capture());
  try {
    record(fixture, "reject", reject); // an identical append with the same timestamp is still new work
  } finally {
    release();
  }
  await pending;
  await persist(capture());
  assert.deepEqual(completions(), []);
  await persist(capture({ ...agent, screen_done: "" }));
  await persist(capture());
  assert.deepEqual(completions(), ["Complete"]);
});

test("notification generations follow question signals and PR revisions, with conservative legacy fallback", () => {
  const ask = { id: "a", name: "burst", question: "Which port?", since: base.since, signal: { action: "ask", at: "signal-1" } };
  const d = { asks: [ask], merge: [pr()], done: [] };
  const generations = () => inbox(d).map((item) => item.generation);
  const revision = (head: string, updated = d.merge[0].updated) => JSON.stringify([head.repeat(40), updated]);
  assert.deepEqual(generations(), [revision("1"), "signal-1"]);
  ask.signal.at = "signal-2";
  d.merge[0].head = "2".repeat(40);
  assert.deepEqual(generations(), [revision("2"), "signal-2"]);
  d.merge[0].updated = "2026-12-09T02:00:00Z"; // A reopened or changed PR can keep the same head SHA.
  assert.equal(generations()[0], revision("2"));
  ask.signal.action = "done"; // A stale completion signal is not the new status question's identity.
  assert.deepEqual(generations(), [revision("2"), base.since]);
  delete d.merge[0].updated;
  assert.equal(generations()[0], undefined);
  // The head alone, for notifications: a new head is a new merge decision (EFT-42).
  assert.equal(inbox(d)[0].head, d.merge[0].head);
  assert.equal(inbox({ asks: [{ id: "a", name: "old", question: "Legacy" }], merge: [], done: [] })[0].generation, undefined);
});

test("handoff uses the effort's configured orchestrator guidance", async () => {
  const text = await handoffText({ ...cfg, burst: { texts: { orchestrator: "Custom coordinator guidance." } } },
    { blocks: [], prs: [], asks: [] });
  assert.match(text, /Custom coordinator guidance/);
  assert.doesNotMatch(text, /Delegate substantive/);
});

test("handoff: a block's status agrees with Needs you, and only the effort's PRs are its open PRs", async () => {
  const orch: Bag = { ...base, id: "orch-1", name: "Lead", role: "orchestrator", state: "done", tickets: [], shared: [], prs: [] };
  const mine = pr({ n: 4906, via: "burst", block: orch }), other = pr({ n: 4946, via: null, url: "u/4946" });
  const text = await handoffText(cfg, { blocks: [orch], prs: [mine, other], asks: [orch], merge: [mine], done: [] });
  assert.match(text, /### Lead \(orchestrator, needs you, placed\)/);
  assert.match(text, /## Open PRs\n- owner\/test#4906 .*ready to merge\)\n/);
  assert.match(text, /## Other open PRs in these repos\n\n- owner\/test#4946 /);
});

test("a missing project lead keeps its own recorded conversation accessible through the archive", () => {
  const lead = { ...cfg, state: join(scratch, "missing-lead.json"), project_lead: "project" };
  const transcript = join(scratch, "lead.jsonl");
  writeFileSync(transcript, "");
  const data = JSON.stringify({
    project_lead: { session: "session:original", block: "block:lead" },
    transcripts: {
      "block:lead": { transcript_path: transcript, kind: "codex", previous: [{ session_id: "previous" }] },
      "block:sibling": { transcript_path: "/sibling.jsonl" },
    },
  });
  writeFileSync(lead.state, data);
  assert.deepEqual(archived(lead), []); // An unavailable Rex inventory cannot establish absence.
  const rows = archived(lead, new Set(["block:sibling"]));
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.id, rows[0]!.role, rows[0]!.transcript, rows[0]!.kind],
    ["block:lead", "orchestrator", transcript, "codex"]);
  assert.deepEqual(rows[0]!.previous, [{ session_id: "previous" }]);
  assert.equal(readFileSync(lead.state, "utf8"), data);
});

test("an effort whose session is gone lists its orchestrator's chat and its bursts' in the archive", () => {
  const gone = { ...cfg, state: join(scratch, "gone-effort.json") };
  const transcript = join(scratch, "orch.jsonl");
  writeFileSync(transcript, "");
  writeFileSync(gone.state, JSON.stringify({
    spawned: { "block:burst": { name: "BURST-1", profile: "backend", at: "2026-12-12T10:00:00Z" } },
    transcripts: { "block:orch": { transcript_path: transcript, kind: "codex" }, "block:burst": { transcript_path: "/b.jsonl" } },
  }));
  const rows = archived(gone, new Set());
  assert.deepEqual(rows.map((r) => [r.id, r.name, r.role]).sort(),
    [["block:burst", "BURST-1", "agent"], ["block:orch", "Lead", "orchestrator"]]);
  // While the session lives, its orchestrator is live too: no guessing.
  assert.deepEqual(archived(gone, new Set(["block:orch"])).map((r) => r.id), ["block:burst"]);
});

test("a gone effort still names its orchestrator after a burst switched blocks or a chat was archived", () => {
  const gone = { ...cfg, state: join(scratch, "gone-switched.json") };
  writeFileSync(gone.state, JSON.stringify({
    spawned: { "block:new": { name: "BURST-1", profile: "backend", at: "2026-12-12T10:00:00Z" } },
    predecessors: { "block:new": "block:old" },
    archived: { "block:closed": { name: "HELPER", role: "agent", closed_at: "2026-12-12T09:00:00Z" } },
    transcripts: {
      "block:orch": { transcript_path: "/orch.jsonl" },
      "block:old": { transcript_path: "/old.jsonl" },
      "block:new": { transcript_path: "/new.jsonl" },
      "block:closed": { transcript_path: "/closed.jsonl" },
    },
  }));
  assert.deepEqual(archived(gone, new Set()).map((r) => [r.id, r.name, r.role]).sort(),
    [["block:closed", "HELPER", "agent"], ["block:new", "BURST-1", "agent"], ["block:orch", "Lead", "orchestrator"]]);
});

test("an explicitly archived legacy lead recorded as a service opens its verified chat", () => {
  const lead = { ...cfg, state: join(scratch, "old-service-lead.json"), project_lead: "project" };
  const row = { name: cfg.orchestrator, role: "service", transcript: "/logs/lead.jsonl", kind: "codex" };
  const data = JSON.stringify({
    transcripts: { "block:lead": { session_id: "thread", transcript_path: row.transcript } },
    archived: { "block:lead": row, "block:service": { ...row, name: "Build" } },
  });
  writeFileSync(lead.state, data);
  const rows = archived(lead);
  assert.equal(rows.find(b => b.id === "block:lead")?.role, "orchestrator");
  assert.equal(rows.find(b => b.id === "block:service")?.role, "service");
  assert.equal(readFileSync(lead.state, "utf8"), data);
});

test("portfolio emits real ownership without promoting ordinary efforts", () => {
  const d = { asks: [], done: [], merge: [], blocks: [{ role: "orchestrator", cwd: scratch }], agent_blocks: [] };
  const member = summary(cfg, true, d);
  assert.equal(member.projectName, scratch.split("/").at(-1));
  assert.equal(member.isProjectLead, false);
  const lead = { ...cfg, project: { host: "local", root: scratch }, project_lead: member.projectKey };
  assert.equal(summary(lead, false).projectKey, member.projectKey);
  assert.equal(summary(lead, false).isProjectLead, true);
  assert.equal(summary(cfg, false).projectKey, undefined);
});

test("dedicated lead handoffs keep the configured project role and context", async () => {
  const text = await handoffText({ ...cfg, project_lead: "owned", project: { host: "local", root: scratch },
    burst: { texts: { project_lead: "Lead {project} from {checkout}." } } }, { blocks: [], prs: [], asks: [] });
  assert.ok(text.includes(`Lead ${scratch} from ${scratch}.`));
  assert.doesNotMatch(text, /Delegate substantive|\{project\}|\{checkout\}/);
});

test("Board CLI projection includes mapped Linear project issues without excluding unmatched teams", async (t) => {
  const old = process.env.LINEAR_API_KEY;
  process.env.LINEAR_API_KEY = "fixture-board-project";
  const projectCfg = {...cfg,project:{host:"local",root:scratch}};
  const {projectConfigUpdate} = await import("../../../../engine/node/src/engine/projectConfig.ts");
  projectConfigUpdate(projectCfg,{
    linear_projects:'[{"id":"board-project-uuid"}]',
    folders:JSON.stringify([{path:scratch,prefixes:["ABC"]}]),
  });
  const requested: string[] = [];
  t.mock.method(globalThis,"fetch",async (_: string | URL, options: RequestInit) => {
    const request = JSON.parse(String(options.body));
    if (!request.variables) return Response.json({data:{}});
    requested.push(request.variables.id);
    return Response.json({data:{project:{issues:{nodes:[
      {identifier:"ABC-10",title:"Suggested folder",team:{key:"ABC"},state:{name:"Todo"}},
      {identifier:"OTHER-11",title:"Unmatched is retained",team:{key:"OTHER"},state:{name:"Todo"}},
    ],pageInfo:{hasNextPage:false}}}}});
  });
  try {
    const d = await collect(projectCfg,{sid:"session:fixture",blocks:blocks(),engine:null,prs:()=>[]});
    const result = await home(projectCfg,d);
    assert.deepEqual(requested,["board-project-uuid"]);
    assert.deepEqual(result.tickets.find((ticket: Bag) => ticket.id === "ABC-10").context_folders,[scratch]);
    assert.deepEqual(result.tickets.find((ticket: Bag) => ticket.id === "OTHER-11").context_folders,[]);
  } finally {
    if (old === undefined) delete process.env.LINEAR_API_KEY; else process.env.LINEAR_API_KEY = old;
  }
});

test("the restored Team Lead check belongs only to its recorded unadopted Codex block", () => {
  const project = { ...cfg, project_lead: true };
  const row = (id: string, label: string): Bag => ({ ...base, app: "", proc: "codex", id, name: "Lead", label, folder: "services" });
  const rows = [row("original", "Lead"), row("sibling", "Worker/Lead")];
  const record = { kind: "codex", session_id: "thread", transcript_path: "/fixture/rollout.jsonl" };
  const state = { transcripts: { original: record, sibling: record }, spawned: {}, archived: {} };
  const checks = (st: Bag, bl: Bag[] = rows, config: Bag = project) =>
    roles(config, bl, st).filter(b => b.needsLeadCheck).map(b => b.id);
  assert.deepEqual(checks(state), ["original"]);
  assert.equal(rows[0]!.role, "service");
  assert.deepEqual(checks(state, [row("original", "Lead"), row("sibling", "Lead")]), []);
  assert.deepEqual(checks({ ...state, archived: { original: {} } }), []);
  assert.deepEqual(checks({ ...state, spawned: { original: {} } }), []);
  assert.deepEqual(checks({ ...state, project_lead: { block: "sibling" } }), []);
  assert.deepEqual(checks(state, rows, cfg), []);
});

test("legacy Team Lead recovery survives a running sibling with the same short name", async () => {
  const project = {
    ...cfg, orchestrator: "Orchestrator", project: { host: "local", root: scratch },
    project_lead: JSON.stringify(["local", scratch]), state: join(scratch, "legacy-lead.json"),
  };
  const original = { ...base, id: "block:original", name: "Orchestrator", label: "Orchestrator", app: "", proc: "codex" };
  const sibling = { ...base, id: "block:sibling", name: "Orchestrator", label: "Worker/Orchestrator", app: "codex" };
  const rollout = join(scratch, "original.jsonl");
  updateState(project, st => {
    st.transcripts[original.id] = { kind: "codex", session_id: "original-thread", transcript_path: rollout };
  });
  const model = await collect(project, {
    sid: "session:legacy", blocks: [sibling, original], engine: null, prs: () => [],
  });
  const board = await home(project, model);
  assert.equal(board.orchestrator, null);
  const [worker, lead] = board.blocks;
  assert.equal(worker.role, "agent");
  assert.ok(!worker.needsLeadCheck);
  assert.equal(lead.id, original.id);
  assert.equal(lead.role, "service");
  assert.equal(lead.needsLeadCheck, true);
  assert.equal(lead.transcript, rollout);

  // An ordinary effort can configure the short name. A saved binding takes precedence over any label.
  assert.equal(roles({ ...project, project_lead: null }, [{ ...sibling }])[0]!.role, "orchestrator");
  const bound = { project_lead: { session: "session:legacy", block: sibling.id } };
  assert.equal(roles(project, [{ ...sibling }], bound)[0]!.role, "orchestrator");
  assert.equal(roles(project, [{ ...original, app: "codex" }])[0]!.role, "orchestrator");
});

test("mapSource and the board's CHECKOUTS section: the checkout map from one collect", async () => {
  const { mapSource } = await import("../../../../engine/node/src/engine/model.ts");
  const { boardText } = await import("../../../../engine/node/src/engine/upkeep.ts");
  const pr = { url: "u1", state: "OPEN", ci: "SUCCESS", repo: "o/r", n: 1, tickets: [] };
  const d: Bag = {
    session: "fx", at: new Date().toISOString(), merge: [pr], asks: [{ id: "b:w", name: "worker", question: "ok?" }], progress: [], agent_blocks: [],
    blocks: [{ id: "b:w", name: "worker", role: "agent", state: "idle" }], prs: [pr],
    checkouts: [{ path: "/r", main: "/r", kind: "main", branch: "main", head: null, base: null, base_commit: null, parent: null, made_by: null,
      writer: "worker", helpers: [], writers: 1, blocks: ["b:w"], changes: 2, pr: { repo: "o/r", n: 1, state: "open", url: "u1" }, orphan: false, missing: false }],
  };
  assert.deepEqual(mapSource(d).prs, [{ url: "u1", state: "open", ci: "pass", merge_ready: true }]);
  assert.deepEqual(mapSource(d).asks, ["b:w"]);
  const text = boardText(d);
  // Plain unless the caller writes to a terminal that takes colour (EFT-303).
  assert.doesNotMatch(text, /\x1b\[/);
  assert.match(boardText(d, true), /\x1b\[1;97;45m fx \x1b\[0m/);
  assert.match(text, /CHECKOUTS\n  r  main checkout  main, 2 uncommitted, #1 open · checks pass · ready  ▲ worker needs you/);
  assert.doesNotMatch(boardText({ ...d, checkouts: [] }), /CHECKOUTS/);
});

test("an orchestrator whose harness exited is still the orchestrator; Doctor names the harness, not a missing block (EFT-300)", () => {
  const fixture: Bag = { ...cfg, orchestrator: "Orchestrator", state: join(scratch, "exited-harness/state.json"), _path: undefined };
  const block = (screen: string, app = "") =>
    roles(fixture, [{ id: "block:o", label: "Orchestrator", name: "Orchestrator", wlabel: "Orchestrator", app, proc: "node", cwd: "", screen }])[0]!;
  const lines = (b: Bag) => doctor(fixture, [{ session_id: "session:fixture", label: fixture.session }], [b], false).filter((l) => /orchestrator/i.test(l));
  const exited = block("You work in /r.\nHarness exited. Press Enter to restart it, or use\nrex-effort switch.\n");
  assert.equal(exited.role, "orchestrator");
  assert.deepEqual(lines(exited), ["the orchestrator's harness exited: press Enter in its block (Orchestrator) to restart it, or rex-effort switch"]);
  // Starting (no status yet) or running: no problem at all. No block with its label: the block is missing.
  assert.deepEqual(lines(block("Starting…")), []);
  assert.deepEqual(lines(block("", "claude-code")), []);
  assert.deepEqual(doctor(fixture, [{ session_id: "session:fixture", label: fixture.session }], [], false).filter((l) => /orchestrator/i.test(l)), ["no orchestrator block labeled Orchestrator"]);
});

test("a service still starting is no lost hold, and sweep frees the holds of blocks that are gone", async () => {
  const fixture: Bag = { ...cfg, state: join(scratch, "holds/state.json"), _path: undefined };
  const live = { id: "block:live", name: "live", role: "agent", cwd: "" };
  updateState(fixture, (st) => {
    st.holds = { "service:web": ["port:4100"], "block:live": ["db:y"] };
  });
  const problems = () => doctor(fixture, [{ session_id: "session:fixture", label: fixture.session }], [live], false).filter((l) => l.includes("holds for a block"));
  assert.deepEqual(problems(), [], "a service:NAME placeholder belongs to a start in progress");
  // A start killed before it cleaned up, and an ad hoc holder that closed: neither is a burst sweep forgets.
  updateState(fixture, (st) => void (st.holds["block:gone"] = ["db:x"]));
  assert.equal(problems().length, 1);
  const board = { sid: null, retire: [], blocks: [live] };
  assert.deepEqual(await sweep(fixture, board, true), ["would free the holds of 2 blocks that are gone"]);
  assert.deepEqual(loadState(fixture).holds["block:gone"], ["db:x"], "a dry run changes nothing");
  await sweep(fixture, board, false);
  assert.deepEqual(loadState(fixture).holds, { "block:live": ["db:y"] });
  assert.deepEqual(problems(), []);
});

test("roles and their folders are config; held lists ports then holds", () => {
  const b = { name: "db-seed", wlabel: null, app: "claude", proc: "", cwd: "/nowhere" };
  assert.equal(role(cfg, b), "agent");
  const custom = { ...cfg, roles: [{ match: "^db-", role: "service" }], role_folders: { service: "Infra" } };
  assert.deepEqual([role(custom, b), folder(custom, b)], ["service", "Infra"]);
  const lead = { name: "Lead", wlabel: "Lead", app: "claude", proc: "", cwd: "/nowhere" };
  assert.equal(role(cfg, lead), "orchestrator");
  assert.equal(role({ ...cfg, orchestrator: null }, lead), "agent");
  assert.equal(role(cfg, { ...lead, app: "", proc: "zsh" }), "shell", "a shell beside it, named after the window");
  assert.equal(held({ ports: [5175, 8001], holds: ["db:x"] }), ":5175 :8001 db:x");
});

test("finish checks: what is left, a DONE distrusted until met, escalation after the last nudge, landed PRs leave the inbox", () => {
  const dir = mkdtempSync(join(tmpdir(), "effort-unmet-"));
  const report = join(dir, "r.md");
  const agent = (checks: string[], prs: Bag[] = [], over: Bag = {}): Bag => ({
    ...base,
    id: "block:B",
    name: "B",
    done: "DONE: r.md",
    prs,
    spawn: { checks, report, dir },
    ...over,
  });
  const left = (b: Bag, commands: Bag = {}) => unmet(b, commands).map(([c]) => c);
  assert.deepEqual(left(agent(["pr", "green", "report"])), ["pr", "report"]);
  writeFileSync(report, "");
  assert.deepEqual(left(agent(["report"])), []);
  assert.deepEqual(left(agent(["pr", "green"], [pr({ ci: "FAILURE" })])), ["green"]);
  assert.deepEqual(left(agent(["pr", "green"], [pr({ ci: "" })])), [], "a repository without checks is green");
  assert.deepEqual(left(agent(["proof"], [pr()])), ["proof"]);
  assert.deepEqual(left(agent(["pr", "green", "proof"], [pr({ state: "MERGED", ci: "FAILURE" })])), []);
  assert.deepEqual(unmet({ ...base, spawn: {} }), [], "not a checked burst");
  const commands = { flag: "test -f flag", why: "echo first; echo 2 files lack tests; exit 1" };
  assert.deepEqual(left(agent(["flag", "nope"]), commands), ["flag", "nope"], "unknown names never pass");
  assert.deepEqual(unmet(agent(["why"]), commands), [["why", "the `why` check does not pass: 2 files lack tests"]]);
  assert.deepEqual(unmet(agent(["why"]), commands, { left: { custom: "{check} says no" } }), [["why", "why says no"]]);

  const st = loadState({ state: join(dir, "state.json") });
  const red = agent(["pr", "green"], [pr({ ci: "FAILURE" })]);
  const ok = agent(["report"], [], { id: "block:ok" });
  const [asks, done] = triage(cfg, [red, ok], st);
  assert.deepEqual([asks.map((b) => b.id), done.map((b) => b.id)], [[], ["block:ok"]]);
  assert.equal(red.done, "");
  assert.match(red.unfinished, /checks are failure on #5/);
  st.nudged[red.id] = { n: cfg.nudge_max, at: "x" };
  red.done = "DONE: r.md";
  assert.match(triage(cfg, [red], st)[0][0]?.question, /^still unfinished after 3 nudges/);

  const working = agent(["pr"], [], { state: "working", done: "" });
  triage(cfg, [working], loadState({ state: join(dir, "none.json") }));
  assert.deepEqual([working.unfinished, working.left.map(([c]: string[]) => c)], ["", ["pr"]], "working: not unfinished yet");

  const landed: Bag = { ...base, id: "block:L", name: "L", done: "/tmp/r.md", spawn: {} };
  const fresh = () => loadState({ state: join(dir, "none.json") });
  landed.prs = [pr({ state: "MERGED" }), pr({ state: "CLOSED" })];
  assert.deepEqual(triage(cfg, [landed], fresh())[1], []);
  landed.prs = [pr({ state: "MERGED" }), pr()];
  assert.deepEqual(triage(cfg, [landed], fresh())[1], [landed]);
  landed.prs = [];
  assert.deepEqual(triage(cfg, [landed], fresh())[1], [landed], "no PR: nothing landed, the DONE stays");
  rmSync(dir, { recursive: true, force: true });
});

test("an accepted burst is finished: no unfinished checks, no nudge, no screen question; a later ask still counts", () => {
  const dir = mkdtempSync(join(tmpdir(), "effort-accepted-"));
  const st = loadState({ state: join(dir, "state.json") });
  const verdict = { verdict: "accepted", text: "", at: "2026-12-12T11:08:00Z", done: null, by: "orch-1" };
  // Done with a PR check it can't meet (no remote), and Codex's screen says it is waiting for approval.
  const b: Bag = { ...base, id: "block:A", name: "BURST-1", state: "done", done: "DONE: local commit", prs: [],
    spawn: { checks: ["pr"], profile: "backend" }, question: "waiting for approval", sure: true, verdict };
  st.nudged[b.id] = { n: cfg.nudge_max, at: "x" };
  const [asks] = triage(cfg, [b], st);
  assert.deepEqual([asks, b.unfinished, b.left], [[], "", []]);
  // "Live bursts" counts only bursts still running: not the accepted one.
  const c = { ...cfg, state: join(dir, "live/state.json") };
  const running: Bag = { ...base, id: "block:R", name: "R", state: "working", spawn: {} };
  updateState(c, (cur: Bag) => Object.assign(cur.spawned, { [b.id]: { name: b.name }, [running.id]: { name: "R" } }));
  assert.equal(summary(c, true, { asks, done: [], merge: [], agent_blocks: [b, running], blocks: [b, running] }).live_bursts, 1);

  // A merge decision is Needs you, so the burst whose PR is ready to merge is live, as on the effort dashboard
  // (EFT-98); while PR status can't be refreshed it is not counted, there either.
  const ready: Bag = { url: "https://github.com/o/r/pull/7", repo: "o/r", n: 7, title: "BURST-1 x", tickets: ["BURST-1"], block: b };
  const merging = { asks, done: [], merge: [ready], agent_blocks: [b, running], blocks: [b, running] };
  assert.equal(summary(c, true, merging).live_bursts, 2);
  assert.equal(summary(c, true, { ...merging, prs_stale: true }).live_bursts, 1);
  const board = { blocks: [b, running].map((x) => ({ ...x, role: "agent", spawn: { profile: "backend" } })), inbox: inbox(merging), prs: [] };
  assert.equal(effortKpis(board as never).liveBursts, 2, "the effort dashboard counts the same");

  const asked: Bag = { ...b, question: "Which origin?", signal: { action: "ask", at: "2026-12-12T11:09:00Z", text: "Which origin?" } };
  assert.deepEqual(triage(cfg, [asked], st)[0], [asked], "an ask after the acceptance is a real question");
  const stale: Bag = { ...b, question: "waiting for approval", verdict: { ...verdict, stale_at: "2026-12-12T11:10:00Z" } };
  triage(cfg, [stale], st);
  assert.notEqual(stale.unfinished, "", "a stale acceptance: its checks are judged again");
  rmSync(dir, { recursive: true, force: true });
});

test("merge-ready: the default rule wants ready, green, approved and proof; custom checks run in the worktree", () => {
  const dir = mkdtempSync(join(tmpdir(), "effort-merge-"));
  const ready = pr({ cell: "n/a" });
  assert.equal(mergeReady(ready), true);
  assert.equal(mergeReady({ ...ready, needs_proof: true }), false);
  assert.equal(mergeReady({ ...ready, needs_proof: true, proof_ok: true }), true);
  const red = pr({ ci: "FAILURE", review: "", cell: "n/a", worktree: dir });
  const commands = { flag: "test -f flag", pr_is_5: 'test "$REX_EFFORT_PR" = 5' };
  assert.equal(mergeReady(red), false);
  assert.equal(mergeReady(red, ["ready"]), true);
  assert.equal(mergeReady(red, ["ready", "nope"], commands), false, "an unknown check never passes");
  writeFileSync(join(dir, "flag"), "");
  assert.equal(mergeReady(red, ["ready", "flag", "pr_is_5"], commands), true);
  assert.equal(mergeReady({ ...red, worktree: null }, ["flag"], commands), false);
  assert.equal(mergeReady({ ...ready, state: "MERGED" }), false);
  rmSync(dir, { recursive: true, force: true });
});
