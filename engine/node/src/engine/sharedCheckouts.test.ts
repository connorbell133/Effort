import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withCommandDeadline } from "./commandDeadline.ts";
import type { Policy } from "./ownership.ts";

// Machine-independent settings and state: the guard's wording comes from the starter, never ~/.rex-effort.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "shared-checkouts-test-")));
process.env.REX_EFFORT_HOME = join(scratch, "config");
process.env.REX_EFFORT_STATE = join(scratch, "state");
test.after(() => rmSync(scratch, { recursive: true, force: true }));
const { assemble } = await import("./checkouts.ts");
const { dueCheckoutNotices } = await import("./acting.ts");
const { guardOf, installGuard } = await import("./ownership.ts");
const { editHooks, starter } = await import("./burst.ts");
const { actions, updateState, loadState } = await import("./core.ts");
const { changedRows, editedFiles, keepCheckouts, readTouches, runTouch, timeline, touchedCommand } = await import("./sharedCheckouts.ts");

function installFixtureGuard(cfg: { name: string; state: string }, checkout: string, members: Policy) {
  return installGuard({ stateDir: dirname(cfg.state), checkout, effort: cfg.name, state: cfg.state, texts: starter.texts, members });
}

test("the timeline puts a changed file down to the one block working there, never to a guess", () => {
  const at = new Date("2026-01-01T00:10:00Z");
  const w = [{ id: "A", name: "a" }];
  assert.deepEqual(timeline("/c", undefined, { x: 1 }, w, [], at), [], "the first look is only a baseline");
  assert.deepEqual(timeline("/c", { x: 1 }, { x: 2, y: 1 }, [...w, { id: "B", name: "b" }], [], at), [], "two working: no one");
  const hooked = [{ checkout: "/c", path: "y", via: "edit", at: "2026-01-01T00:09:30Z" }];
  assert.deepEqual(timeline("/c", { x: 1, z: 3 }, { x: 2, y: 1, z: 3 }, w, hooked, at), [
    { at: at.toISOString(), block: "A", name: "a", checkout: "/c", path: "x", via: "timeline" },
  ]);
});

test("changed: what a block touched and still has open, its area, and its commits in that area", () => {
  const touches = [
    { checkout: "/c", block: "OLD", path: "src/a", via: "edit" },
    { checkout: "/c", block: "B", path: "docs/x", via: "edit" },
    { checkout: "/c", block: "NEW", path: "gone", via: "timeline" },
  ];
  const rows = changedRows({ ids: ["OLD", "NEW"], owns: ["src"], alone: false, checkout: "/c", dirty: ["src/a", "src/b", "docs/x"], touches, commits: ["src/c", "docs/y"] });
  assert.deepEqual(rows, [
    { path: "src/a", how: ["edit", "area"], committed: false },
    { path: "src/b", how: ["area"], committed: false },
    { path: "src/c", how: ["commit"], committed: true },
  ]);
  assert.deepEqual(
    changedRows({ ids: ["H"], owns: [], alone: true, checkout: "/c", dirty: ["q"], touches: [], commits: [] }).map((r) => r.how),
    [["checkout"]],
  );
});

test("an expired host edit check cannot interpret a timed-out Git lookup as permission to edit", () => {
  const touch = { files: [join(scratch, "file")], block: "block:worker", tool: "edit", check: true, failed: false };
  assert.throws(() => withCommandDeadline(Date.now() - 1, () =>
    runTouch(touch, { guard: () => true, warn() {} })), /deadline expired/);
});

test("a shared checkout shows each writer's area, two blocks changing one file, and a change outside an area", () => {
  const blocks = [
    { id: "A", name: "a", role: "agent", top: "/r", spawn: {} },
    { id: "B", name: "b", role: "agent", top: "/r", spawn: {} },
    { id: "H", name: "h", role: "agent", top: "/r", spawn: { shared: true, dir: "/r", branch: "main" } },
  ];
  const policy = {
    "/r": {
      A: { name: "a", role: "writer" as const, owns: ["src"] },
      B: { name: "b", role: "writer" as const, owns: ["docs"] },
      H: { name: "h", role: "helper" as const, owns: [] },
    },
  };
  const touches = [
    { checkout: "/r", block: "A", path: "src/x", at: "2026-01-01T00:00:00Z" },
    { checkout: "/r", block: "H", path: "src/x", at: "2026-01-01T00:01:00Z" },
    { checkout: "/r", block: "B", path: "src/y", at: "2026-01-01T00:02:00Z" },
    { checkout: "/r", block: "A", path: "docs/old", at: "2026-01-01T00:00:00Z" },
    { checkout: "/r", block: "B", path: "docs/old", at: "2026-01-01T00:03:00Z" },
  ];
  const [c] = assemble({
    trees: new Map([["/r", [{ path: "/r", head: "h", branch: "main" }]]]),
    changes: new Map([["/r", 3]]),
    dirty: new Map([["/r", ["src/x", "src/y", "docs/old"]]]),
    committed: new Map([["/r\0docs/old", Date.parse("2026-01-01T00:02:00Z")]]),
    blocks,
    prs: [],
    repos: new Map(),
    policy,
    touches,
    exists: () => true,
  });
  assert.equal(c!.made_by, null, "a burst into an existing checkout did not make it");
  assert.deepEqual(c!.areas, { a: ["src"], b: ["docs"] });
  assert.deepEqual(c!.helpers, ["h"]);
  assert.equal(c!.overlap, false);
  assert.deepEqual(c!.collisions, [{ path: "src/x", blocks: ["a", "h"] }], "a touch before the last commit no longer counts");
  assert.deepEqual(c!.outside, [{ path: "src/y", block: "b", owns: ["docs"] }]);
  const due = dueCheckoutNotices({ checkouts: [c] }, { pushed: {} }, { collision: "C {path} {blocks}", outside: "O {block} {path}", notice_guard: "G {name}: {text}" }, [
    { action: "guard", refused: false, at: new Date().toISOString(), block: "A", name: "a", text: "switched" },
    { action: "guard", refused: true, at: new Date().toISOString(), block: "H", name: "h", text: "refused" },
  ]);
  assert.deepEqual(due.map(([, to, msg]) => [to, msg]), [
    [["a", "h"], "C src/x a and h"],
    [["b"], "O b src/y"],
    [[], "G a: switched"],
  ]);
  const pushed = Object.fromEntries(due.map(([k]) => [k, "x"]));
  assert.deepEqual(dueCheckoutNotices({ checkouts: [c] }, { pushed }, {}, []), [], "each is raised once");
});

test("touched: Claude's edit hooks refuse a file outside the block's area and record the edits they let through", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "touched-")));
  const block = process.env.REX_BLOCK;
  try {
    const repo = join(tmp, "r");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    mkdirSync(join(repo, "src"));
    const state = join(tmp, "state", "state.json");
    installGuard({
      stateDir: join(tmp, "state"),
      checkout: repo,
      effort: "t",
      state,
      texts: { edit_outside: "NO {path} {owner}" },
      members: { W: { name: "w", role: "writer", owns: ["src"] }, V: { name: "v", role: "writer", owns: ["docs"] } },
    });
    process.env.REX_BLOCK = "W";
    const hook = (path: string) => JSON.stringify({ cwd: repo, tool_input: { file_path: path } });
    const denied = JSON.parse(touchedCommand({ check: true }, hook("docs/new.md")));
    assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(denied.hookSpecificOutput.permissionDecisionReason, "NO docs/new.md v");
    assert.equal(touchedCommand({ check: true }, hook(join(repo, "src/a.ts"))), "");
    assert.equal(touchedCommand({}, hook(join(repo, "src/a.ts"))), "");
    assert.deepEqual(readTouches(state).map((t) => [t.block, t.checkout, t.path, t.via]), [["W", repo, "src/a.ts", "edit"]]);
    process.env.REX_BLOCK = "SOMEONE";
    assert.equal(touchedCommand({ check: true }, hook("docs/new.md")), "", "a block outside the policy is not guarded");
    assert.equal(touchedCommand({ check: true }, JSON.stringify({ tool_input: { file_path: join(tmp, "elsewhere") } })), "");
  } finally {
    if (block === undefined) delete process.env.REX_BLOCK;
    else process.env.REX_BLOCK = block;
    rmSync(tmp, { recursive: true, force: true });
  }
});

const repoIn = (dir: string) => {
  const repo = join(dir, "r");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "i"]);
  return repo;
};
test("supervised Git refuses a helper before touching HEAD, index or working files", async () => {
  const { guardedGitEnv } = await import("./supervisor.ts");
  const tmp = mkdtempSync(join(scratch, "git-command-"));
  const repo = repoIn(tmp);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  git("config", "alias.co", "switch");
  git("branch", "alternate");
  writeFileSync(join(repo, "file"), "original");
  git("add", "file");
  git("commit", "-qm", "add file");
  const cfg = { name: "t", state: join(tmp, "state", "state.json") };
  installFixtureGuard(cfg, repo, { H: { role: "helper", name: "helper", owns: [] }, W: { role: "writer", name: "writer", owns: [] } });
  writeFileSync(join(repo, "file"), "staged");
  git("add", "file");
  writeFileSync(join(repo, "file"), "uncommitted");
  const index = git("ls-files", "-s");
  const branch = git("symbolic-ref", "HEAD");
  const head = git("rev-parse", "HEAD");
  const env = guardedGitEnv({ ...process.env, REX_BLOCK: "H", REX_EFFORT_NODE: process.execPath });
  for (const args of [["switch", "-f", "alternate"], ["co", "-f", "alternate"], ["reset", "--hard", "HEAD~"], ["stash", "push"], ["commit", "--no-verify", "-m", "bad"]]) {
    const p = spawnSync("git", ["-C", repo, ...args], { cwd: tmp, env, encoding: "utf8" });
    assert.equal(p.status, 1, p.stderr);
    assert.match(p.stderr, /may not run git.*command did not run/i);
    assert.equal(git("ls-files", "-s"), index);
    assert.equal(git("symbolic-ref", "HEAD"), branch);
    assert.equal(git("rev-parse", "HEAD"), head);
    assert.equal(readFileSync(join(repo, "file"), "utf8"), "uncommitted");
  }
  assert.equal(spawnSync("git", ["-C", repo, "stash", "list"], { env }).status, 0);
  assert.equal(spawnSync("git", ["-C", repo, "status"], { env }).status, 0);
});

test("an edit reservation stops an overlapping edit and notifies both blocks", () => {
  const tmp = mkdtempSync(join(scratch, "collision-"));
  const repo = repoIn(tmp);
  const cfg = { name: "t", state: join(tmp, "state", "state.json") };
  installFixtureGuard(cfg, repo, { A: { role: "writer", name: "first", owns: [] }, B: { role: "helper", name: "second", owns: [] } });
  const file = join(repo, "shared.txt");
  const hook = (id: string, stage: string) => JSON.stringify({ tool_use_id: id, hook_event_name: stage, tool_input: { file_path: file } });
  const old = process.env.REX_BLOCK;
  try {
    process.env.REX_BLOCK = "A";
    assert.equal(touchedCommand({ check: true }, hook("one", "PreToolUse")), "");
    process.env.REX_BLOCK = "B";
    const result = JSON.parse(touchedCommand({ check: true }, hook("two", "PreToolUse")));
    assert.equal(result.hookSpecificOutput.permissionDecision, "deny");
    assert.match(result.hookSpecificOutput.permissionDecisionReason, /shared.txt.*first/);
    assert.equal(existsSync(file), false);
    const due = dueCheckoutNotices({ checkouts: [] }, { pushed: {} }, { notice_guard: "{text}" }, actions(cfg));
    assert.deepEqual(due.map((notice) => notice[1]), [["second", "first"]]);
    process.env.REX_BLOCK = "A";
    writeFileSync(file, "first agent's work");
    touchedCommand({}, hook("one", "PostToolUse"));
    process.env.REX_BLOCK = "B";
    assert.match(touchedCommand({ check: true }, hook("retry", "PreToolUse")), /permissionDecision.*deny/);
    assert.equal(readFileSync(file, "utf8"), "first agent's work");
    rmSync(file);
    assert.equal(touchedCommand({ check: true }, hook("three", "PreToolUse")), "");
    touchedCommand({}, hook("three", "PostToolUseFailure"));
    process.env.REX_BLOCK = "A";
    assert.equal(touchedCommand({ check: true }, hook("four", "PreToolUse")), "");
  } finally {
    if (old === undefined) delete process.env.REX_BLOCK;
    else process.env.REX_BLOCK = old;
  }
});

for (const scenario of ["clean handoff", "successor identity"]) {
  test("edit ownership follows a " + scenario, () => {
    const tmp = mkdtempSync(join(scratch, "edit-owner-"));
    const repo = repoIn(tmp);
    const cfg = { name: "t", state: join(tmp, "state", "state.json") };
    const first = { role: "writer" as const, name: "first", owns: [] };
    const second = { role: "helper" as const, name: "second", owns: [] };
    installFixtureGuard(cfg, repo, { A: first, B: second });
    const file = join(repo, "shared.txt");
    const runHook = (block: string, id: string, check: boolean) => {
      process.env.REX_BLOCK = block;
      return touchedCommand({ check }, JSON.stringify({
        tool_use_id: id,
        hook_event_name: check ? "PreToolUse" : "PostToolUse",
        tool_input: { file_path: file },
      }));
    };
    const old = process.env.REX_BLOCK;
    try {
      assert.equal(runHook("A", "a1", true), "");
      writeFileSync(file, "first agent's changes");
      runHook("A", "a1", false);
      if (scenario === "clean handoff") {
        rmSync(file);
        assert.equal(runHook("B", "b1", true), "");
        writeFileSync(file, "second agent's changes");
        runHook("B", "b1", false);
        assert.equal(runHook("B", "b2", true), "");
      } else {
        updateState(cfg, (st) => { st.predecessors.A2 = "A"; });
        installFixtureGuard(cfg, repo, { A2: first, B: second });
        assert.equal(runHook("A2", "a2", true), "");
        assert.match(runHook("B", "b1", true), /permissionDecision.*deny/);
      }
    } finally {
      if (old === undefined) delete process.env.REX_BLOCK;
      else process.env.REX_BLOCK = old;
    }
  });
}

const members = (dir: string) => JSON.parse(readFileSync(join(dir, "policy.json"), "utf8")).members;

test("keepCheckouts drops blocks that left a checkout, rewrites its guard, and removes it when nothing is left to guard", async () => {
  const tmp = realpathSync(mkdtempSync(join(scratch, "keep-")));
  const repo = repoIn(tmp);
  const cfg = { name: "t", state: join(tmp, "state", "state.json") };
  const pol = {
    A: { name: "a", role: "writer" as const, owns: [] },
    B: { name: "b", role: "helper" as const, owns: [] },
    C: { name: "c", role: "helper" as const, owns: [] },
  };
  updateState(cfg, (s) => void (s.checkout_policy = { [repo]: pol }));
  installFixtureGuard(cfg, repo, pol);
  const dir = guardOf(repo)!;
  assert.ok(dir);
  const look = (...ids: string[]) =>
    keepCheckouts(cfg, [{ path: repo, blocks: ids }], ids.map((id) => ({ id, name: id.toLowerCase(), state: "idle" })), new Map([[repo, []]]));
  await look("A", "B", "C");
  assert.deepEqual(Object.keys(loadState(cfg).checkout_policy[repo]), ["A", "B", "C"], "no one left: nothing changes");
  await look("A", "B");
  assert.deepEqual(loadState(cfg).checkout_policy[repo], { A: pol.A, B: pol.B });
  assert.equal(guardOf(repo), dir, "two blocks still share it: the guard stays");
  assert.deepEqual(Object.keys(members(dir)), ["A", "B"]);
  await look("A");
  assert.deepEqual(loadState(cfg).checkout_policy[repo], { A: pol.A });
  assert.equal(guardOf(repo), null, "one writer of the whole checkout: no guard");
  await look();
  assert.equal(loadState(cfg).checkout_policy[repo], undefined, "everyone left: the policy goes");
});

test("writer: overlapping writers become helpers, a writer of a separate area stays a writer, and the guard follows", () => {
  const tmp = realpathSync(mkdtempSync(join(scratch, "writer-")));
  const repo = repoIn(tmp);
  const home = join(tmp, "home");
  mkdirSync(join(home, "efforts"), { recursive: true });
  writeFileSync(join(home, "efforts/target.json"), JSON.stringify({ session: "session:s", orchestrators: ["Lead"] }));
  const block = (id: string, label: string) => ({
    block: { creator_name: "com.superlogical.terminal", block_id: id, label },
    status: { records: [{ app: "claude-code" }] },
    process: { foreground: { cwd: repo } },
  });
  const snapshot = { blocks: [block("block:lead", "Lead"), block("block:a", "a"), block("block:b", "b"), block("block:c", "c")] };
  writeFileSync(join(tmp, "rex"), `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(snapshot))});\n`, { mode: 0o700 });
  const env = { ...process.env, PATH: tmp + ":/usr/bin:/bin", REX_EFFORT_HOME: home, REX_EFFORT_STATE: join(tmp, "state"), REX_BLOCK: "" };
  const cfg = { name: "target", state: join(tmp, "state", "target", "state.json") };
  updateState(cfg, (s) => {
    s.checkout_policy = {
      [repo]: {
        "block:lead": { name: "Lead", role: "writer", owns: ["docs"] },
        "block:a": { name: "a", role: "writer", owns: ["src/api"] },
        "block:b": { name: "b", role: "writer", owns: ["src-old"] },
        "block:c": { name: "c", role: "helper", owns: [] },
      },
    };
    s.spawned["block:a"] = { name: "a", dir: repo, checkout_role: "writer", owns: ["src/api"] };
  });
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const out = execFileSync(process.execPath, [cli, "-e", "target", "writer", repo, "c", "--owns", "src"], { env, encoding: "utf8" });
  assert.match(out, /c writes .*src.*now helpers: a\./);
  const pol = loadState(cfg).checkout_policy[repo];
  assert.deepEqual(
    Object.fromEntries(Object.entries(pol).map(([id, m]: [string, any]) => [id, [m.role, m.owns]])),
    {
      "block:lead": ["writer", ["docs"]],
      "block:a": ["helper", ["src/api"]],
      "block:b": ["writer", ["src-old"]],
      "block:c": ["writer", ["src"]],
    },
  );
  assert.deepEqual(
    [loadState(cfg).spawned["block:a"].shared, loadState(cfg).spawned["block:a"].checkout_role],
    [true, "helper"],
    "a's burst record follows",
  );
  assert.equal(members(guardOf(repo)!)["block:c"].role, "writer");
  assert.equal(members(guardOf(repo)!)["block:a"].role, "helper");
});

test("the plugin's edit hooks start Node only in a checkout with a guard", () => {
  const tmp = realpathSync(mkdtempSync(join(scratch, "hooks-")));
  const hooks = JSON.parse(readFileSync(fileURLToPath(new URL("../../../../hooks/hooks.json", import.meta.url)), "utf8")).hooks;
  const commands = ["PreToolUse", "PostToolUse"].map((k) => hooks[k][0].hooks[0].command as string);
  const plain = repoIn(join(tmp, "plain"));
  const guarded = repoIn(join(tmp, "guarded"));
  installGuard({ stateDir: join(tmp, "state"), checkout: guarded, effort: "t", state: join(tmp, "state", "state.json"), texts: {}, members: { H: { name: "h", role: "helper", owns: [] } } });
  const node = join(tmp, "node"), ran = join(tmp, "ran");
  writeFileSync(node, `#!/bin/sh\necho "$PWD $3" >> ${JSON.stringify(ran)}\n`, { mode: 0o700 });
  const hook = (command: string, cwd: string, project: string, block = "H") =>
    execFileSync("sh", ["-c", command], { cwd, env: { ...process.env, REX_BLOCK: block, REX_EFFORT_NODE: node, CLAUDE_PLUGIN_ROOT: tmp, CLAUDE_PROJECT_DIR: project } });
  for (const cwd of [plain, guarded]) for (const command of commands) hook(command, cwd, cwd);
  hook(commands[0]!, guarded, guarded, "");
  // Claude's cwd can move (a `cd` into an added directory) while the block still works in its guarded checkout.
  hook(commands[0]!, plain, guarded);
  assert.equal(readFileSync(ran, "utf8"), `${guarded} --check\n${guarded} \n${plain} --check\n`);
});

test("keepCheckouts keeps a part only the policy records while its block is away: an orchestrator made a helper stays one", async () => {
  const tmp = realpathSync(mkdtempSync(join(scratch, "away-")));
  const repo = repoIn(tmp);
  const cfg = { name: "t", state: join(tmp, "state", "state.json") };
  const pol = { O: { name: "Lead", role: "helper" as const, owns: [] }, A: { name: "a", role: "writer" as const, owns: [] } };
  updateState(cfg, (s) => void (s.checkout_policy = { [repo]: pol }));
  installFixtureGuard(cfg, repo, pol);
  const all = [{ id: "O", name: "Lead", role: "orchestrator", state: "idle" }, { id: "A", name: "a", role: "agent", state: "idle" }, { id: "V", name: "v", role: "agent", state: "idle" }];
  const look = (...ids: string[]) => keepCheckouts(cfg, [{ path: repo, blocks: ids }], all, new Map([[repo, []]]));
  await look("O", "A", "V");
  await look("A");
  assert.deepEqual(loadState(cfg).checkout_policy[repo], pol, "the helper part stays; a visitor with a default part drops");
  await look("O", "A");
  assert.deepEqual(loadState(cfg).checkout_policy[repo], pol);
  assert.equal(members(guardOf(repo)!).O.role, "helper");
  await keepCheckouts(cfg, [{ path: repo, blocks: ["A"] }], [all[1]!], new Map([[repo, []]]));
  assert.deepEqual(loadState(cfg).checkout_policy[repo], { A: pol.A }, "its block is gone: it drops");
});


test("keepCheckouts forgets the parts and the guard of a checkout that is gone, and keeps one it only cannot see", async () => {
  const tmp = realpathSync(mkdtempSync(join(scratch, "gone-")));
  const repo = repoIn(tmp);
  const wt = join(tmp, "wt");
  execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "side", wt]);
  const cfg = { name: "t", state: join(tmp, "state", "state.json") };
  const pol = { A: { name: "a", role: "writer" as const, owns: ["src"] }, B: { name: "b", role: "writer" as const, owns: ["docs"] } };
  updateState(cfg, (s) => void (s.checkout_policy = { [wt]: pol }));
  installFixtureGuard(cfg, wt, pol);
  const dir = guardOf(wt)!;
  assert.ok(existsSync(join(dir, "policy.json")));
  // No row for it (Rex could not be read): nothing is forgotten while the checkout stands.
  await keepCheckouts(cfg, [], [], new Map());
  assert.deepEqual(loadState(cfg).checkout_policy[wt], pol);
  // Merged back, abandoned or swept: the worktree is removed, and its parts and guard go with it.
  execFileSync("git", ["-C", repo, "worktree", "remove", "--force", wt]);
  await keepCheckouts(cfg, [], [], new Map());
  assert.equal(loadState(cfg).checkout_policy[wt], undefined);
  assert.equal(existsSync(dir), false);
});

test("editedFiles: Claude's file, and every file a Codex patch adds, changes, deletes or moves to", () => {
  assert.deepEqual(editedFiles({ tool_input: { file_path: "/r/a" } }), ["/r/a"]);
  const command = [
    "*** Begin Patch",
    "*** Add File: src/new.ts",
    "+x",
    "*** Update File: src/old.ts",
    "*** Move to: src/moved.ts",
    "@@",
    "-*** Add File: not/a/header",
    "+y",
    "*** Delete File: docs/gone.md",
    "*** Update File: src/new.ts",
    "*** End Patch",
  ].join("\n");
  assert.deepEqual(editedFiles({ tool_name: "apply_patch", tool_input: { command } }), ["src/new.ts", "src/old.ts", "src/moved.ts", "docs/gone.md"]);
  assert.deepEqual(editedFiles({ tool_name: "exec_command", tool_input: { command } }), []);
});

test("Codex's apply_patch hook: the block is found by its thread, a collision stops the whole patch and frees the rest", () => {
  const tmp = mkdtempSync(join(scratch, "codex-edit-"));
  const repo = repoIn(tmp);
  const cfg = { name: "t", state: join(tmp, "state", "state.json") };
  installFixtureGuard(cfg, repo, { A: { role: "writer", name: "claude", owns: [] }, C: { role: "writer", name: "codex", owns: ["src"] } });
  updateState(cfg, (st) => {
    st.transcripts.C = { session_id: "thread-c", kind: "codex" };
  });
  const patch = (...files: string[]) => ["*** Begin Patch", ...files.map((f) => "*** Update File: " + f), "*** End Patch"].join("\n");
  // The Codex daemon runs every thread's hooks with the $REX_BLOCK of the block that started it: here A's.
  const codex = (id: string, stage: string, ...files: string[]) => {
    process.env.REX_BLOCK = "A";
    try {
      return touchedCommand({ check: stage === "PreToolUse" }, JSON.stringify({
        session_id: "thread-c", cwd: repo, tool_name: "apply_patch", tool_use_id: id, hook_event_name: stage, tool_input: { command: patch(...files) },
      }));
    } finally {
      delete process.env.REX_BLOCK;
    }
  };
  const claude = (id: string, stage: string, file: string) => {
    process.env.REX_BLOCK = "A";
    try {
      return touchedCommand({ check: stage === "PreToolUse" }, JSON.stringify({ tool_use_id: id, hook_event_name: stage, tool_input: { file_path: join(repo, file) } }));
    } finally {
      delete process.env.REX_BLOCK;
    }
  };
  const old = process.env.REX_BLOCK;
  delete process.env.REX_BLOCK;
  try {
    assert.match(codex("x", "PreToolUse", "README.md"), /permissionDecision.*deny/, "outside its area, as for Claude");
    assert.equal(claude("a1", "PreToolUse", "src/shared.ts"), "");
    const denied = JSON.parse(codex("c1", "PreToolUse", "src/mine.ts", "src/shared.ts"));
    assert.match(denied.hookSpecificOutput.permissionDecisionReason, /codex cannot edit src\/shared.ts.*claude/);
    const claims = loadState(cfg).editClaims;
    assert.deepEqual(Object.keys(claims).map((k) => JSON.parse(k)[1]), ["src/shared.ts"], "src/mine.ts is given back");
    const due = dueCheckoutNotices({ checkouts: [] }, { pushed: {} }, { notice_guard: "{text}" }, actions(cfg));
    assert.deepEqual(due.map((notice) => notice[1]), [["codex", "claude"]]);
    assert.equal(codex("c2", "PreToolUse", "src/mine.ts"), "");
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src/mine.ts"), "codex");
    assert.equal(codex("c2", "PostToolUse", "src/mine.ts"), "");
    assert.deepEqual(readTouches(cfg.state).map((t) => [t.block, t.path]), [["C", "src/mine.ts"]]);
    assert.match(claude("a2", "PreToolUse", "src/mine.ts"), /permissionDecision.*deny/, "Codex's uncommitted work is protected too");
    const stranger = JSON.stringify({ session_id: "someone-else", cwd: repo, tool_name: "apply_patch", tool_input: { command: patch("README.md") } });
    assert.equal(touchedCommand({ check: true }, stranger), "", "a conversation that is no block of the policy is not guarded");
  } finally {
    if (old === undefined) delete process.env.REX_BLOCK;
    else process.env.REX_BLOCK = old;
  }
});

test("the Codex edit hook rex-effort passes runs `touched` for real, without $REX_BLOCK, only in a guarded checkout", () => {
  const tmp = realpathSync(mkdtempSync(join(scratch, "codex-hook-")));
  const plain = repoIn(join(tmp, "plain"));
  const guarded = repoIn(join(tmp, "guarded"));
  const cfg = { name: "t", state: join(tmp, "state", "state.json") };
  installFixtureGuard(cfg, guarded, { C: { role: "writer", name: "codex", owns: ["src"] }, A: { role: "writer", name: "other", owns: ["docs"] } });
  updateState(cfg, (st) => void (st.transcripts.C = { session_id: "thread-c", kind: "codex" }));
  const command = editHooks(starter.agents.codex)!.PreToolUse[0].hooks[0].command as string;
  const { REX_BLOCK: _, ...env } = process.env;
  // The hook's input comes from a file, as a pipe would break (EPIPE) when the unguarded hook exits before reading it.
  const run = (cwd: string) => {
    const input = join(tmp, "hook-input.json");
    writeFileSync(input, JSON.stringify({ session_id: "thread-c", cwd, tool_name: "apply_patch", tool_use_id: "p", hook_event_name: "PreToolUse",
      tool_input: { command: "*** Begin Patch\n*** Add File: docs/x.md\n+x\n*** End Patch" } }));
    const fd = openSync(input, "r");
    try {
      return execFileSync("sh", ["-c", command], { cwd, env, encoding: "utf8", stdio: [fd, "pipe", "pipe"] });
    } finally {
      closeSync(fd);
    }
  };
  assert.equal(run(plain), "", "an unguarded checkout never starts Node");
  const out = JSON.parse(run(guarded));
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /docs\/x\.md/);
});
