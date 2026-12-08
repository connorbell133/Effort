import assert from "node:assert/strict";
import { test } from "node:test";
import type { Block, InboxItem } from "../../../shared/effort";
import { archivedAsBlock, burstTree } from "../lib/blocks.ts";
import { agentRows, closeVerb, finishedAgents, needsYou, sidebarTree } from "./Sidebar.logic.ts";

const b = (id: string, role: Block["role"], profile: string | null = null, parent: string | null = null) =>
  ({ id, name: id, role, profile, parent }) as Block;

const blocks = [
  b("orch", "orchestrator"),
  b("board", "cockpit"),
  b("dev", "service"),
  b("zsh", "shell"),
  b("rec", "recorder"),
  b("notes", "agent"), // an agent nobody burst
  b("old-orch", "orchestrator"), // a second orchestrator-like block: just another agent
  b("a", "agent", "ui"),
  b("c", "agent", "ui", "b"), // a burst of a burst of a burst, listed before its parent
  b("b", "agent", "backend", "a"),
  b("orphan", "agent", "ui", "gone"), // its parent closed
  b("x", "agent", "ui", "y"), // a parent cycle with no root
  b("y", "agent", "ui", "x"),
];

const ids = (bs: Block[]) => bs.map((x) => x.id).join(",");

test("sidebarTree puts bursts and hand-started agents in one Agents section, without the orchestrator", () => {
  const { agents, groups } = sidebarTree(blocks, "orch");
  assert.equal(ids(agents), "notes,old-orch,a,c,b,orphan,x,y");
  assert.deepEqual(
    groups.map((g) => `${g.key}=${ids(g.blocks)}`),
    ["services=dev", "shells=zsh", "recorders=rec"],
  );
});

test("sidebarTree names a pane beside the orchestrator after it and its role", () => {
  const orch = { ...b("orch", "orchestrator"), name: "Orchestrator" };
  const pane = { ...b("pane", "shell"), name: "Orchestrator" };
  const { groups } = sidebarTree([orch, pane], "orch");
  assert.equal(groups[0]!.blocks[0]!.name, "Orchestrator · shell");
});

test("sidebarTree without an orchestrator keeps every agent and drops empty groups", () => {
  const { agents, groups } = sidebarTree([b("a", "agent", "ui"), b("orch", "orchestrator"), b("zsh", "shell")], null);
  assert.equal(ids(agents), "a,orch");
  assert.deepEqual(groups.map((g) => g.key), ["shells"]);
});

type Opts = Parameters<typeof agentRows>[1];
const base: Opts = { inbox: [], show: "all", sort: "status", query: "", activeId: null };
const rows = (agents: Block[], o: Partial<Opts> = {}) => {
  const r = agentRows(agents, { ...base, ...o });
  return { rows: r.rows.map((x) => `${x.block.id}:${x.depth}${x.receded ? "r" : ""}`), hidden: r.hidden };
};
const s = (id: string, state: string, extra: Partial<Block> = {}) =>
  ({ id, name: id, role: "agent", profile: "ui", parent: null, state, prs: [], unfinished: null, since: null, ...extra }) as Block;
const openPr = { state: "open" } as Block["prs"][number];
const inboxFor = (block: string) => ({ id: `ask:${block}`, kind: "ask", block, title: "", text: "" }) as InboxItem;

test("agentRows nests by parent: orphans and cycle members at the top level", () => {
  const agents = sidebarTree(blocks, "orch").agents.map((x) => ({ ...x, state: "idle", prs: [], unfinished: null }));
  assert.deepEqual(rows(agents).rows, ["notes:0", "old-orch:0", "a:0", "b:1", "c:2", "orphan:0", "x:0", "y:0"]);
});

test("needsYou: an asking or blocked state, an unfinished DONE, or an inbox item", () => {
  assert.equal(needsYou(s("a", "blocked"), []), true);
  assert.equal(needsYou(s("a", "asking"), []), true);
  assert.equal(needsYou(s("a", "done", { unfinished: "ci" }), []), true);
  assert.equal(needsYou(s("a", "idle"), [inboxFor("a")]), true);
  assert.equal(needsYou(s("a", "idle"), [inboxFor("b")]), false);
  assert.equal(needsYou(s("a", "working"), []), false);
});

test("Active hides done without an open PR and exited; keeps done with an open PR, idle and needs you", () => {
  const agents = [
    s("done", "done"),
    s("gone", "exited"),
    s("pr", "done", { prs: [openPr] }),
    s("idle", "idle"),
    s("asks", "done"),
  ];
  const r = rows(agents, { show: "active", inbox: [inboxFor("asks")] });
  assert.deepEqual(r.rows, ["asks:0", "idle:0", "pr:0"]);
  assert.equal(r.hidden, 2);
  // Needs you shows only what needs you; the rest go to the Completed fold, none lost.
  assert.deepEqual(rows(agents, { show: "needs-you", inbox: [inboxFor("asks")] }).rows, ["asks:0"]);
  const r2 = agentRows(agents, { show: "active", sort: "status", query: "", activeId: null, inbox: [inboxFor("asks")] });
  assert.equal(r2.rows.length + r2.rest.length, 5);
});

test("a hidden parent of a shown child stays, receded, and is not counted as hidden", () => {
  const agents = [s("p", "done"), s("kid", "working", { parent: "p" }), s("solo", "exited")];
  assert.deepEqual(rows(agents, { show: "active" }), { rows: ["p:0r", "kid:1"], hidden: 1 });
});

test("the route's block and search matches are never hidden", () => {
  const agents = [s("done-a", "done"), s("done-b", "exited"), s("work", "working")];
  assert.deepEqual(rows(agents, { show: "needs-you", activeId: "done-b" }).rows, ["done-b:0"]);
  assert.deepEqual(rows(agents, { show: "needs-you", query: "done" }), { rows: ["done-a:0", "done-b:0"], hidden: 0 });
});

test("each sort orders siblings and keeps children under their parent", () => {
  const agents = [
    s("zed", "done", { since: "2026-12-07T10:00:00Z" }),
    s("kid2", "working", { parent: "zed", since: "2026-12-07T09:00:00Z" }),
    s("kid1", "idle", { parent: "zed", since: "2026-12-07T12:00:00Z" }),
    s("amy", "working", { since: "2026-12-07T08:00:00Z" }),
    s("bob", "exited"),
    s("cal", "idle", { since: "2026-12-07T11:00:00+01:00" }), // 10:00Z: a tie with zed keeps Python's order
    s("dan", "blocked"),
  ];
  assert.deepEqual(rows(agents, { sort: "status" }).rows, ["dan:0", "amy:0", "cal:0", "zed:0", "kid2:1", "kid1:1", "bob:0"]);
  assert.deepEqual(rows(agents, { sort: "recent" }).rows, ["zed:0", "kid1:1", "kid2:1", "cal:0", "amy:0", "bob:0", "dan:0"]);
  assert.deepEqual(rows(agents, { sort: "name" }).rows, ["amy:0", "bob:0", "cal:0", "dan:0", "zed:0", "kid1:1", "kid2:1"]);
});

const p = (id: string, parent: string | null, role: Block["role"] = "agent") => ({ id, name: id, role, parent }) as Block;

test("finishedAgents: done, with no open PR and nothing unfinished", () => {
  const pr = (state: "open" | "merged") => ({ state }) as Block["prs"][number];
  const a = (id: string, extra: Partial<Block>) => ({ ...b(id, "agent", "ui"), state: "idle", prs: [], unfinished: null, ...extra }) as Block;
  const inbox = [{ id: "done:said", kind: "done", block: "said", title: "", text: "" }] as InboxItem[];
  const got = finishedAgents(
    [
      a("done", { state: "done" }),
      a("merged", { state: "done", prs: [pr("merged")] }),
      a("said", {}), // idle, but its DONE line is in the inbox
      a("open-pr", { state: "done", prs: [pr("open")] }),
      a("left", { state: "done", unfinished: "no report" }),
      a("idle", {}),
      { ...a("svc", { state: "done" }), role: "service" },
    ],
    inbox,
  );
  assert.equal(ids(got), "done,merged,said");
});

test("closeVerb: agents retire, services and shells stop, the orchestrator and Board never", () => {
  assert.deepEqual(
    (["agent", "recorder", "service", "shell", "orchestrator", "cockpit"] as const).map((role) => closeVerb({ role })),
    ["Retire", "Retire", "Stop", "Stop", null, null],
  );
});

test("archivedAsBlock reads as a closed block with its transcript and PRs", () => {
  const blk = archivedAsBlock({
    id: "block:x", name: "x", role: "agent", profile: "ui", task: "t", cwd: "/w", transcript: "/t.jsonl", screen: null,
    report: null, prs: [{ repo: "o/r", n: 7, url: "u", state: "merged" }], branch: null, closed_at: "2026-12-07T12:00:00Z",
  });
  assert.equal(blk.state, "closed");
  assert.equal(blk.transcript, "/t.jsonl");
  assert.deepEqual([blk.prs[0]!.n, blk.prs[0]!.state, blk.since], [7, "merged", "2026-12-07T12:00:00Z"]);
});

test("burstTree nests children under their parent, in order, and skips non-bursts", () => {
  const tree = burstTree([p("a", null), p("svc", null, "service"), p("c", "b"), p("b", "a"), p("d", "gone")]);
  assert.deepEqual(
    tree.map((r) => `${r.block.id}:${r.depth}`),
    ["a:0", "b:1", "c:2", "d:0"],
  );
});

test("agentRows keeps an unread Done block under Active", () => {
  const done = s("d", "done");
  assert.equal(rows([done], { show: "active" }).rows.length, 0);
  assert.equal(rows([done], { show: "active", unread: () => true }).rows.length, 1);
});
