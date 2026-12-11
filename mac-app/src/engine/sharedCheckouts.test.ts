import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assemble } from "./checkouts.ts";
import { dueCheckoutNotices } from "./acting.ts";
import { installGuard } from "./ownership.ts";
import { changedRows, readTouches, timeline, touchedCommand } from "./sharedCheckouts.ts";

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
