import assert from "node:assert/strict";
import { test } from "node:test";
import type { Checkout } from "./effort.ts";
import { agentState, blockChip, laneEffort, mapLanes, mapLines, mapRows, originText, tipParts, treePrefix, type MapSource } from "./checkoutMap.ts";

const co = (path: string, over: Partial<Checkout> = {}): Checkout => ({
  path, main: "/r/app", kind: path === "/r/app" ? "main" : "worktree", branch: null, head: null, base: null, base_commit: null,
  parent: null, made_by: null, writer: null, helpers: [], writers: 0, blocks: [], changes: 0, pr: null, orphan: false,
  missing: false, ...over,
});

const source = (over: Partial<MapSource> = {}): MapSource => ({
  effort: "alpha",
  checkouts: [
    co("/r/app", { branch: "main", writer: "Orchestrator", writers: 1, blocks: ["b:o"] }),
    co("/w/login", { branch: "login", base: "main", parent: "/r/app", made_by: "login", writer: "login", helpers: ["review"], writers: 1, blocks: ["b:l", "b:r"], changes: 3,
      pr: { repo: "o/app", n: 7, state: "open", url: "u7" } }),
    co("/w/login-alt", { branch: "login-alt", base: "login", parent: "/w/login", made_by: "alt", writer: "alt", writers: 1, blocks: ["b:a"] }),
    co("/w/old", { branch: "old", made_by: "old", pr: { repo: "o/app", n: 3, state: "merged", url: "u3" } }),
    co("/w/stray", { branch: "stray", orphan: true }),
  ],
  blocks: [
    { id: "b:o", name: "Orchestrator", role: "orchestrator", state: "idle" },
    { id: "b:l", name: "login", role: "agent", state: "working" },
    { id: "b:r", name: "review", role: "agent", state: "idle" },
    { id: "b:a", name: "alt", role: "agent", state: "idle" },
  ],
  prs: [{ url: "u7", state: "open", ci: "pass", merge_ready: false }],
  asks: ["b:a"],
  ...over,
});

test("a fork hangs under its parent, any other checkout under the main checkout", () => {
  const lanes = mapLanes([source()]);
  const by = new Map(lanes.map((l) => [l.checkout.path, l]));
  assert.equal(by.get("/r/app")!.origin, "root");
  assert.equal(by.get("/w/login")!.parentKey, "local:/r/app");
  assert.equal(by.get("/w/login")!.origin, "base");
  assert.equal(by.get("/w/login-alt")!.parentKey, "local:/w/login");
  assert.equal(by.get("/w/login-alt")!.origin, "fork");
  const keyed = new Map(lanes.map((l) => [l.key, l]));
  assert.equal(originText(by.get("/w/login-alt")!, keyed), "forked from login");
  assert.equal(originText(by.get("/w/login")!, keyed), "off main");
});

test("agents carry their state and part; the PR its checks", () => {
  const login = mapLanes([source()]).find((l) => l.name === "login")!;
  assert.deepEqual(login.agents.map((a) => [a.name, a.state, a.role]), [["login", "working", "writer"], ["review", "idle", "helper"]]);
  assert.deepEqual(login.pr, { n: 7, url: "u7", state: "open", ci: "pass", merge_ready: false });
  assert.deepEqual(tipParts(login), ["login", "3 uncommitted", "#7 open · checks pass"]);
  const alt = mapLanes([source()]).find((l) => l.name === "login-alt")!;
  assert.equal(alt.agents[0]!.state, "needs-you");
});

test("agentState: the block's one status; an ask wins, then working; accepted and exited are done", () => {
  const b = (state: string, more: object = {}) => ({ id: "b", state, ...more });
  assert.equal(agentState(b("working"), true), "needs-you");
  // Rex's blocked state alone is not Needs you: the engine turns it into an ask unless it was answered.
  assert.equal(agentState(b("blocked"), false), "idle");
  assert.equal(agentState(b("working"), false), "working");
  assert.equal(agentState(b("exited"), false), "done");
  assert.equal(agentState(b("idle"), false), "idle");
  assert.equal(agentState(b("done", { unfinished: "open the pull request" }), false), "unfinished");
  assert.equal(agentState(b("idle"), false, true), "done");
  const verdict = { verdict: "accepted" as const, text: "", at: "2026-12-12T11:08:00Z", done: null, by: null };
  assert.equal(agentState(b("done", { unfinished: "open the pull request", verdict }), false), "done");
});

test("trouble: missing, two writers, orphan", () => {
  const lanes = mapLanes([source({ checkouts: [co("/r/app"), co("/w/x", { missing: true, writers: 2 }), co("/w/y", { orphan: true })] })]);
  assert.deepEqual(lanes.find((l) => l.name === "x")!.trouble, ["missing", "two-writers"]);
  assert.deepEqual(lanes.find((l) => l.name === "y")!.trouble, ["orphan"]);
});

test("the same checkout in two efforts is one lane: blocks joined, writers added up, orchestrators counted once", () => {
  const beta: MapSource = {
    effort: "beta",
    checkouts: [co("/r/app", { branch: "main", writer: "Lead", writers: 1, blocks: ["b:x"] }), co("/w/stray", { branch: "stray", orphan: false, blocks: ["b:y"], writers: 1, writer: "y" })],
    blocks: [{ id: "b:x", name: "Lead", role: "orchestrator", state: "working" }, { id: "b:y", name: "y", role: "agent", state: "idle" }],
    prs: [],
    asks: [],
  };
  const lanes = mapLanes([source(), beta]);
  const main = lanes.find((l) => l.checkout.path === "/r/app")!;
  assert.deepEqual(main.efforts, ["alpha", "beta"]);
  assert.deepEqual(main.agents.map((a) => `${a.effort}/${a.name}`), ["alpha/Orchestrator", "beta/Lead"]);
  assert.deepEqual(main.trouble, [], "each effort's orchestrator in the main checkout is not two writers");
  // an orphan in one effort that another works in is not an orphan
  assert.deepEqual(lanes.find((l) => l.name === "stray")!.trouble, []);
  // but an unshared agent of the other effort there is a second writer
  const agent: MapSource = { ...beta, checkouts: [co("/r/app", { writer: "y", writers: 1, blocks: ["b:y"] })] };
  assert.deepEqual(mapLanes([source(), agent]).find((l) => l.checkout.path === "/r/app")!.trouble, ["two-writers"]);
});

test("a checkout's merge-back and abandon run in the effort whose burst made it", () => {
  // beta works in alpha's /w/login with a --dir helper: beta made nothing there, and its dashboard lists beta first.
  const beta: MapSource = {
    effort: "beta",
    checkouts: [co("/w/login", { branch: "login", helpers: ["help"], blocks: ["b:h"] })],
    blocks: [{ id: "b:h", name: "help", role: "agent", state: "idle" }],
    prs: [],
    asks: [],
  };
  const login = mapLanes([beta, source()]).find((l) => l.checkout.path === "/w/login")!;
  assert.deepEqual([login.checkout.made_by, login.madeIn], ["login", "alpha"]);
  assert.equal(laneEffort(login, "beta", { maker: true }), "alpha", "beta's abandon would be refused: beta made nothing here");
  assert.equal(laneEffort(login, "beta", {}), "beta", "a fork from beta's dashboard starts in beta");
  assert.equal(laneEffort(login, "gamma", {}), "beta", "an effort that does not know the checkout: the first that does");
  const main = mapLanes([source()]).find((l) => l.checkout.kind === "main")!;
  assert.equal(main.madeIn, null);
});

test("finished lanes fold under their parent until it is expanded", () => {
  const lanes = mapLanes([source()]);
  const rows = mapRows(lanes);
  assert.deepEqual(rows.map((r) => (r.kind === "fold" ? `fold ${r.count}` : r.lane.name)), ["app", "login", "login-alt", "stray", "fold 1"]);
  const open = mapRows(lanes, { expanded: new Set(["local:/r/app"]) });
  assert.deepEqual(open.map((r) => (r.kind === "fold" ? `fold ${r.count} ${r.open}` : r.lane.name)), ["app", "login", "login-alt", "stray", "old", "fold 1 true"]);
});

test("one effort's map keeps the lanes above its own", () => {
  const beta: MapSource = { effort: "beta", checkouts: [co("/r/app"), co("/w/b", { made_by: "b", blocks: ["b:b"], writer: "b", writers: 1 })],
    blocks: [{ id: "b:b", name: "b", role: "agent", state: "working" }], prs: [], asks: [] };
  const lanes = mapLanes([source(), beta]);
  assert.deepEqual(mapRows(lanes, { effort: "beta" }).map((r) => (r.kind === "lane" ? r.lane.name : "fold")), ["app", "b"]);
});

test("a cycle of parents is cut, never looped", () => {
  const lanes = mapLanes([source({ checkouts: [co("/w/a", { parent: "/w/b", main: "/x" }), co("/w/b", { parent: "/w/a", main: "/x" })] })]);
  assert.equal(lanes.filter((l) => l.parentKey === null).length, 1);
  assert.equal(mapRows(lanes).length, 2);
});

test("the text map: tree prefixes, words for every state", () => {
  const lines = mapLines(mapLanes([source()]));
  assert.equal(lines[0], "app  main checkout  main, clean  ○ Orchestrator idle");
  assert.equal(lines[1], "├─ login  off main  login, 3 uncommitted, #7 open · checks pass  ● login working  ○ (review) idle");
  assert.equal(lines[2], "│  └─ login-alt  forked from login  login-alt, clean  ▲ alt needs you");
  assert.equal(lines[3], "├─ stray  worktree  stray, clean  ORPHAN");
  assert.equal(lines[4], "└─ … 1 finished");
  assert.equal(treePrefix({ depth: 0, last: true, rails: [] }), "");
});

test("blockChip: the checkout's folder name, branch and part", () => {
  const checkouts = source().checkouts;
  assert.deepEqual(blockChip({ checkout: "/w/login", checkout_role: "helper", branch: null }, checkouts), { name: "login", path: "/w/login", branch: "login", role: "helper" });
  assert.equal(blockChip({ checkout: null, checkout_role: null, branch: null }, checkouts), null);
  assert.equal(blockChip({ checkout: "/elsewhere/x", checkout_role: null, branch: "b" }, undefined)!.branch, "b");
});

test("writers who share a checkout by area are its writers on the map, and no two-writers trouble; overlapping ones are", () => {
  const blocks: MapSource["blocks"] = [
    { id: "b:s", name: "api", role: "agent", state: "working" },
    { id: "b:d", name: "docs", role: "agent", state: "idle" },
    { id: "b:h", name: "review", role: "agent", state: "idle" },
  ];
  const shared = (over: Partial<Checkout> = {}) =>
    mapLanes([source({ blocks, checkouts: [co("/r/app"), co("/w/x", { branch: "x", parent: "/r/app", base: "main", made_by: "api", writer: "api", helpers: ["review"], writers: 2, blocks: ["b:s", "b:d", "b:h"], areas: { api: ["src"], docs: ["docs"] }, overlap: false, ...over })] })]);
  const lane = shared().find((l) => l.name === "x")!;
  assert.deepEqual(lane.trouble, []);
  assert.deepEqual(lane.agents.map((a) => [a.name, a.role]), [["api", "writer"], ["docs", "writer"], ["review", "helper"]]);
  assert.equal(mapLines(shared()).at(-1), "└─ x  off main  x, clean  ● api working  ○ docs idle  ○ (review) idle");
  // Areas that overlap, or a second writer no area names (an older CLI, a block that moved in), are the trouble.
  assert.deepEqual(shared({ overlap: true }).find((l) => l.name === "x")!.trouble, ["two-writers"]);
  assert.deepEqual(shared({ areas: { api: [] }, overlap: false }).find((l) => l.name === "x")!.trouble, ["two-writers"]);
  assert.deepEqual(shared({ areas: undefined, overlap: undefined }).find((l) => l.name === "x")!.trouble, ["two-writers"]);
});

test("a fork under a checkout whose PR is merged keeps its row, and its parent's", () => {
  const lanes = mapLanes([source({
    checkouts: [
      co("/r/app", { branch: "main", blocks: ["b:o"] }),
      co("/w/a", { branch: "a", made_by: "a", pr: { repo: "o/app", n: 3, state: "merged", url: "u3" } }),
      co("/w/b", { branch: "b", parent: "/w/a", made_by: "alt", writer: "alt", writers: 1, blocks: ["b:a"] }),
      co("/w/c", { branch: "c", parent: "/w/b", made_by: "c", pr: { repo: "o/app", n: 4, state: "closed", url: "u4" } }),
    ],
  })]);
  // a is not folded while b under it is in use; c, with nothing under it, still is.
  assert.deepEqual(lanes.map((l) => [l.name, l.finished]), [["app", false], ["a", false], ["b", false], ["c", true]]);
  const lines = mapLines(lanes);
  assert.equal(lines.length, 4);
  assert.match(lines[2]!, /b {2}forked from a .*▲ alt needs you/);
  assert.match(lines[3]!, /… 1 finished/);
});

test("one effort's map folds a finished checkout whose only unfinished fork is another effort's and not shown", () => {
  const merged = co("/w/a", { branch: "a", made_by: "a", pr: { repo: "o/app", n: 3, state: "merged", url: "u3" } });
  const alpha = source({ checkouts: [co("/r/app", { branch: "main", blocks: ["b:o"] }), merged] });
  const beta: MapSource = { effort: "beta", checkouts: [co("/r/app"), co("/w/b", { branch: "b", parent: "/w/a", made_by: "b", writer: "b", writers: 1, blocks: ["b:b"] })],
    blocks: [{ id: "b:b", name: "b", role: "agent", state: "working" }], prs: [], asks: [] };
  const lanes = mapLanes([alpha, beta]);
  const names = (effort: string | null) => mapRows(lanes, { effort }).map((r) => (r.kind === "fold" ? `fold ${r.count}` : r.lane.name));
  // Everyone's map shows a open, for b under it; alpha's own map does not show b, so a is finished there.
  assert.deepEqual(names(null), ["app", "a", "b"]);
  assert.deepEqual(names("alpha"), ["app", "fold 1"]);
  assert.deepEqual(names("beta"), ["app", "a", "b"]);
  assert.equal(lanes.find((l) => l.name === "a")!.finished, false, "the lanes themselves are not changed");
});

test("another effort's checkout is not a lane of this effort's map; its owner's source shows it as theirs (EFT-337)", () => {
  const theirs = co("/w/two", { branch: "two", elsewhere: { effort: "beta", what: "its burst two" } });
  const alone = mapLanes([source({ checkouts: [...source().checkouts, theirs] })]);
  assert.equal(alone.find((l) => l.checkout.path === "/w/two"), undefined, "alpha's dashboard leaves beta's worktree out");
  const beta: MapSource = { effort: "beta", checkouts: [co("/w/two", { branch: "two", made_by: "two" })], blocks: [], prs: [], asks: [] };
  const both = mapLanes([source({ checkouts: [...source().checkouts, theirs] }), beta]).find((l) => l.checkout.path === "/w/two")!;
  assert.deepEqual([both.efforts, both.madeIn], [["beta"], "beta"]);
});

test("this effort's agents in another effort's checkout stay on its lane, with their asks and writes; the owner made it", () => {
  // alpha's --dir burst "fix" writes in beta's worktree /w/two while beta's own writer "two" writes there too.
  const theirs = co("/w/two", { branch: "two", writer: "fix", writers: 1, blocks: ["b:f"], elsewhere: { effort: "beta", what: "its burst two" } });
  const alpha = source({ checkouts: [...source().checkouts, theirs], blocks: [...source().blocks, { id: "b:f", name: "fix", role: "agent", state: "working" }], asks: ["b:f"] });
  const alone = mapLanes([alpha]).find((l) => l.checkout.path === "/w/two")!;
  assert.deepEqual(alone.agents.map((a) => [a.name, a.state, a.role]), [["fix", "needs-you", "writer"]], "alpha still sees its agent waiting there");
  assert.equal(alone.madeIn, null, "alpha does not claim to have made it");
  const beta: MapSource = { effort: "beta", checkouts: [co("/w/two", { branch: "two", made_by: "two", writer: "two", writers: 1, blocks: ["b:t"] })],
    blocks: [{ id: "b:t", name: "two", role: "agent", state: "working" }], prs: [], asks: [] };
  for (const sources of [[alpha, beta], [beta, alpha]]) {
    const lane = mapLanes(sources).find((l) => l.checkout.path === "/w/two")!;
    assert.equal(lane.madeIn, "beta");
    assert.deepEqual(lane.agents.map((a) => a.name).sort(), ["fix", "two"]);
    assert.ok(lane.trouble.includes("two-writers"), "two efforts' writers in one checkout");
  }
});
