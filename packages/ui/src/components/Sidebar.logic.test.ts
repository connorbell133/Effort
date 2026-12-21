import assert from "node:assert/strict";
import { test } from "node:test";
import type { Block, EffortSummary, InboxItem } from "../shared/effort";
import { archivedAsBlock, burstTree } from "../lib/blocks.ts";
import { agentRows, burstRestFoldKey, closeVerb, effortSearch, finishedAgents, needsYou, searchMatches, sidebarTree, activeEfforts, effortActivity, projectGroups, projectLocation, projectLeadTree, projectLeadRoute, sidebarScopeForRoute, unreadAgentIds } from "./Sidebar.logic.ts";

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

test("sidebarTree puts bursts and hand-started agents in one Agents section, with the orchestrator apart", () => {
  const { orchestrator, agents, groups } = sidebarTree(blocks, "orch");
  assert.equal(orchestrator?.id, "orch");
  assert.equal(ids(agents), "notes,old-orch,a,c,b,orphan,x,y");
  assert.deepEqual(
    groups.map((g) => `${g.key}=${ids(g.blocks)}`),
    ["services=dev", "shells=zsh", "recorders=rec"],
  );
});

test("sidebarTree lists a new effort's orchestrator when it is the only block", () => {
  const orch = { ...b("orch", "orchestrator"), name: "Orchestrator" };
  const { orchestrator, agents, groups } = sidebarTree([orch], "orch");
  assert.equal(orchestrator?.id, "orch");
  assert.equal(agents.length + groups.length, 0);
  // A project lead's Bursts list leaves it out: the Team lead row stands for it.
  assert.equal(sidebarTree(projectLeadTree([orch], "orch").quick, "orch").orchestrator, null);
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
test("burst fold preferences belong to one section and Show preset", () => {
  const project = '["local","project"]:bursts';
  const effort = "local:effort:agents";
  const expanded = { [burstRestFoldKey(project, "needs-you")]: true, [burstRestFoldKey(effort, "active")]: true };
  assert.equal(expanded[burstRestFoldKey(project, "active")] ?? false, false);
  assert.equal(expanded[burstRestFoldKey(effort, "needs-you")] ?? false, false);
  assert.equal(expanded[burstRestFoldKey("local:sibling:agents", "active")] ?? false, false);
  assert.equal(expanded[burstRestFoldKey(effort, "active")], true);
});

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

test("needsYou: an actionable inbox item only; Rex's blocked state alone (an answered question) is not", () => {
  assert.equal(needsYou(s("a", "blocked"), []), false);
  assert.equal(needsYou(s("a", "asking"), []), false);
  assert.equal(needsYou(s("a", "blocked"), [inboxFor("a")]), true);
  assert.equal(needsYou(s("a", "done", { unfinished: "ci" }), []), false);
  assert.equal(needsYou(s("a", "idle"), [inboxFor("a")]), true);
  assert.equal(needsYou(s("a", "idle"), [inboxFor("b")]), false);
  const report = { ...inboxFor("a"), kind: "done" } as const;
  assert.equal(needsYou(s("a", "done"), [report]), false);
  assert.equal(needsYou(s("a", "done"), [report, inboxFor("a")]), true);
  assert.equal(rows([s("a", "idle")], { show: "active", inbox: [report] }).rows.length, 0);
  assert.equal(needsYou(s("a", "working"), []), false);
});

test("Open hides done without an open PR and exited; keeps done with an open PR, idle and needs you", () => {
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

test("Working shows actual live workers, current conversation, questions and unread reports; folds every other worker", () => {
  const agents = [
    s("old-idle", "idle", { since: "2000-01-01T00:00:00Z" }),
    s("finished", "done"),
    s("working", "working", { parent: "finished" }),
    s("unread", "done"),
    s("question", "idle"),
    s("selected", "idle"),
    s("exited", "exited"),
  ];
  const opts: Opts = { ...base, show: "working", activeId: "selected", inbox: [inboxFor("question")], unread: b => b.id === "unread" };
  const result = agentRows(agents, opts);
  assert.deepEqual(result.rows.map(r => `${r.block.id}${r.receded ? ":ancestor" : ""}`), ["question", "selected", "finished:ancestor", "working", "unread"]);
  assert.deepEqual(result.rest.map(b => b.id), ["old-idle", "exited"]);
  assert.equal(result.hidden, 2);
  assert.deepEqual(agentRows(agents, { ...opts, query: "old-idle" }).rows.map(r => r.block.id), ["old-idle"]);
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
  // dan is blocked but nothing in the inbox asks: an answered question ranks with the idle ones.
  assert.deepEqual(rows(agents, { sort: "status" }).rows, ["amy:0", "cal:0", "dan:0", "zed:0", "kid2:1", "kid1:1", "bob:0"]);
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

test("archivedAsBlock preserves the recorded harness along with the transcript and PRs", () => {
  const archived = {
    id: "block:x", name: "x", role: "agent" as const, profile: "ui", task: "t", cwd: "/w", transcript: "/t.jsonl", screen: null,
    report: null, prs: [{ repo: "o/r", n: 7, url: "u", state: "merged" as const }], branch: null, closed_at: "2026-12-07T12:00:00Z",
  };
  const blk = archivedAsBlock({ ...archived, kind: "codex" });
  assert.equal(blk.state, "closed");
  assert.equal(blk.transcript, "/t.jsonl");
  assert.equal(blk.harness, "codex");
  assert.equal(archivedAsBlock(archived).harness, null);
  assert.deepEqual([blk.prs[0]!.n, blk.prs[0]!.state, blk.since], [7, "merged", "2026-12-07T12:00:00Z"]);
});

test("burstTree nests children under their parent, in order, and skips non-bursts", () => {
  const tree = burstTree([p("a", null), p("svc", null, "service"), p("c", "b"), p("b", "a"), p("d", "gone")]);
  assert.deepEqual(
    tree.map((r) => `${r.block.id}:${r.depth}`),
    ["a:0", "b:1", "c:2", "d:0"],
  );
});

test("agentRows keeps an unread Done block under Open", () => {
  const done = s("d", "done");
  assert.equal(rows([done], { show: "active" }).rows.length, 0);
  assert.equal(rows([done], { show: "active", unread: () => true }).rows.length, 1);
});

test("bulk read targets unread completions of the current Bursts group", () => {
  const since = "2026-12-08T01:00:00Z";
  const blocks = [
    s("lead", "done", { role: "orchestrator", since }),
    s("direct", "done", { since }),
    s("child", "idle", { parent: "direct" }),
    s("read", "done", { since }),
    s("asking", "asking"),
    s("manual", "done", { parent: "elsewhere", since }),
    s("service", "done", { role: "service", profile: null, since }),
  ];
  const inbox: InboxItem[] = [
    { id: "done:child", kind: "done", block: "child", at: since, title: "DONE child", text: "Finished" },
    { id: "ask:asking", kind: "ask", block: "asking", at: since, title: "NEEDS YOU", text: "Review this" },
    { id: "done:retired", kind: "done", block: "retired", at: since, title: "DONE retired", text: "Finished" },
  ];
  const groups = (scope: Block[]) => sidebarTree(scope, "lead").agents;
  const quick = groups(projectLeadTree(blocks, "lead").quick);
  const visitedAt = (id: string) => id === "read" ? Date.parse(since) : undefined;
  assert.deepEqual([...unreadAgentIds(quick, inbox, visitedAt)], ["direct", "child"]);
  assert.deepEqual([...unreadAgentIds(groups(blocks), inbox, visitedAt)], ["direct", "child", "manual"]);
  assert.equal(unreadAgentIds(quick, inbox, () => Date.parse(since)).size, 0);
  const next = { ...inbox[0]!, at: "2026-12-08T02:00:00Z" };
  assert.deepEqual([...unreadAgentIds(quick, [next, ...inbox], () => Date.parse(since))], ["child"]);
});

const effort = (name: string, extra: Partial<EffortSummary> = {}): EffortSummary => ({
  name, session: name, host: "local", live: true, effort: true, archived: null, problems: [], needs_you: 0,
  live_bursts: 0, merge_ready: 0, last_activity: null, orchestrator: null, ...extra,
});

test("Active only keeps efforts that are working, need you or have problems, and their bursts", () => {
  const unread = () => undefined;
  // P2 beta 5: cli is blocked on Codex's prompt (so Rex does not say working) and store asks a question.
  const todo = effort("todo-cli", {
    activity: [s("cli", "blocked", { role: "agent" })],
    inbox: [inboxFor("store"), { ...inboxFor("cli"), id: "ask:cli" }],
  });
  // P1 #15: an effort whose session is gone has problems.
  const broken = effort("study", { live: false, problems: ["no Rex session named 'study'"], inbox: null });
  const working = effort("busy", { activity: [s("b", "working")], inbox: [] });
  const reported = effort("reported", { activity: [s("r", "idle")], inbox: [{ id: "done:r", kind: "done", block: "r", title: "", text: "", at: "2026-12-12T11:00:00Z" }] });
  const quiet = effort("quiet", { activity: [s("q", "idle")], inbox: [] });
  const archived = effort("old", { archived: "2026-12-01", problems: ["gone"] });
  assert.deepEqual([todo, broken, working, reported, quiet, archived].map((e) => effortActivity(e, unread)),
    ["needs-you", "problems", "working", "unread", null, null]);
  assert.deepEqual(activeEfforts([todo, broken, working, reported, quiet, archived], unread).map((e) => e.name),
    ["todo-cli", "study", "busy", "reported"]);
  assert.equal(effortActivity(reported, () => Date.parse("2026-12-12T12:00:00Z")), null, "a report you read is not active");
  // A burst Rex marks done without a DONE report is still an unread completion until you look.
  const rexDone = effort("rex-done", { activity: [s("d", "done", { since: "2026-12-12T11:00:00Z" })], inbox: [] });
  assert.equal(effortActivity(rexDone, unread), "unread");
  assert.equal(effortActivity(rexDone, () => Date.parse("2026-12-12T12:00:00Z")), null);
});

test("projects use host and root identity, never their display name or ordinary effort position", () => {
  const a = effort("Ordinary", { projectKey: "/a/repo", projectName: "repo" });
  const lead = effort("Dedicated", { ...a, name: "Dedicated", session: "Dedicated", isProjectLead: true });
  const other = effort("Other", { projectKey: "/b/repo", projectName: "repo" });
  const remote = { ...a, host: "dev" };
  const unknown = effort("Plain session", { effort: false });
  const { projects, ungrouped } = projectGroups([a, unknown, other, remote, lead]);
  assert.equal(projects.length, 3);
  assert.equal(projects.find((p) => p.lead)?.lead, lead);
  assert.deepEqual(projects.find((p) => p.lead)?.efforts, [a]);
  assert.equal(projects.filter((p) => !p.lead).length, 2);
  assert.deepEqual(ungrouped, [unknown]);
  assert.deepEqual(projectGroups([a]).projects[0]?.lead, null);
});

test("portfolio activity reordering does not move projects or their effort siblings", () => {
  const a = effort("A", { projectKey: "/a", projectName: "A" });
  const b = effort("B", { projectKey: "/a", projectName: "A" });
  const c = effort("C", { projectKey: "/b", projectName: "B" });
  assert.deepEqual(projectGroups([c, b, a]), projectGroups([a, c, b]));
  const secondLead = { ...b, isProjectLead: true };
  const firstLead = { ...a, isProjectLead: true };
  const p = projectGroups([secondLead, firstLead]).projects[0]!;
  assert.equal(p.lead, firstLead);
  assert.deepEqual(p.efforts, [secondLead]);
  const current = { ...secondLead, projectLeadGeneration: 2 };
  const recovered = projectGroups([current, firstLead]).projects[0]!;
  assert.equal(recovered.lead, current);
  assert.deepEqual(recovered.efforts, [firstLead]);
});

test("project Bursts include only a dedicated lead's direct bursts and their descendants", () => {
  const leadBlocks = [b("orch", "orchestrator"), b("manual", "agent"), b("direct", "agent", "ui"),
    b("explicit", "agent", "ui", "orch"), b("child", "agent", "ui", "direct"),
    b("manual-child", "agent", "ui", "manual"), b("orphan", "agent", "ui", "gone"),
    b("cycle-a", "agent", "ui", "cycle-b"), b("cycle-b", "agent", "ui", "cycle-a"),
    b("service", "service")];
  const tree = projectLeadTree(leadBlocks, "orch");
  assert.equal(ids(tree.quick), "direct,explicit,child");
  assert.equal(ids(tree.other), "orch,manual,manual-child,orphan,cycle-a,cycle-b,service");
  assert.deepEqual(leadBlocks.map((b) => b.id), ["orch", "manual", "direct", "explicit", "child", "manual-child", "orphan", "cycle-a", "cycle-b", "service"]);
});

test("a lead-only project still exists with an empty named Efforts group", () => {
  const lead = effort("Dedicated", { projectKey: "/repo", projectName: "repo", isProjectLead: true });
  const { projects, ungrouped } = projectGroups([lead]);
  assert.equal(projects.length, 1);
  assert.equal(projects[0]!.lead, lead);
  assert.deepEqual(projects[0]!.efforts, []);
  assert.deepEqual(ungrouped, []);
});

test("sidebar selector follows deep links by host, including plain sessions and archived efforts", () => {
  const local = effort("Same", { projectKey: "/repo" });
  const remote = { ...local, host: "dev" };
  const plain = effort("Plain", { effort: false });
  const archived = effort("Old", { ...local, name: "Old", archived: "2026-12-08" });
  const all = [local, remote, plain, archived];
  assert.equal(sidebarScopeForRoute(all, "dev", "Same"), JSON.stringify(["dev", "/repo"]));
  assert.equal(sidebarScopeForRoute(all, "local", "Same"), JSON.stringify(["local", "/repo"]));
  assert.equal(sidebarScopeForRoute(all, "local", "Plain"), "*sessions");
  assert.equal(sidebarScopeForRoute(all, "local", "Old"), "*archived");
  assert.equal(sidebarScopeForRoute(all, undefined, undefined), null);
  assert.equal(sidebarScopeForRoute(all, "missing", "Same"), null);
});

test("duplicate project labels can show their checkout without exposing the composite UI key", () => {
  const location = (projectKey: string) => projectLocation(projectGroups([effort("A", { projectKey })]).projects[0]!);
  assert.equal(location(JSON.stringify(["dev", "/checkout/repo"])), "/checkout/repo");
  assert.equal(location("/legacy/repo"), "/legacy/repo");
  assert.equal(location("{}"), "{}");
});

test("project burst partition keeps descendants once, in board order, and other lead blocks available", () => {
  const child = b("child", "agent", "ui", "direct");
  const direct = b("direct", "agent", "ui", "orch");
  const board = [child, b("manual", "agent"), b("service", "service"), direct, b("orch", "orchestrator")];
  const { quick, other } = projectLeadTree(board, "orch");
  assert.deepEqual(quick, [child, direct]);
  assert.equal(new Set([...quick, ...other]).size, board.length);
  assert.equal(ids(sidebarTree(other, "orch").agents), "manual");
  assert.equal(ids(sidebarTree(other, "orch").groups[0]!.blocks), "service");
});

test("first-click lead routing uses the returned orchestrator and host before portfolio refresh", async () => {
  const route = await projectLeadRoute({ name: "dedicated", session: "Dedicated", path: "/fixture/lead.json", host: "local", orchestrator: "new-lead" }, "dev", async () => {
    assert.fail("The returned orchestrator needs no board lookup");
  });
  assert.deepEqual(route, { host: "local", effort: "dedicated", block: "new-lead" });
});

test("lead routing falls back to its own board and never sends an unavailable lead to the dashboard", async () => {
  assert.deepEqual(await projectLeadRoute({ name: "dedicated", session: "Dedicated", path: "/fixture/lead.json" }, "dev", async (name) => {
    assert.equal(name, "dedicated"); return { orchestrator: "ready-lead" };
  }), { host: "dev", effort: "dedicated", block: "ready-lead" });
  await assert.rejects(projectLeadRoute({ name: "dedicated", session: "Dedicated", path: "/fixture/lead.json", orchestrator: null }, "local", async () => ({ orchestrator: null })), /still starting/);
});

test("unmet finish checks do not enter Needs you; a real ask or merge decision still does", () => {
  const agent = s("a", "idle", { unfinished: "CI pending", prs: [openPr] });
  assert.equal(needsYou(agent, []), false);
  assert.deepEqual(rows([agent], { show: "needs-you" }).rows, []);
  assert.equal(needsYou(agent, [inboxFor("a")]), true);
  assert.equal(needsYou(agent, [{ ...inboxFor("a"), kind: "merge" }]), true);
});


test("project dashboard deep links select the project without a lead or an effort route", () => {
  const member = effort("ordinary", { projectKey: JSON.stringify(["local", "/repo"]) });
  assert.equal(sidebarScopeForRoute([member], undefined, undefined, member.projectKey), JSON.stringify([member.host, member.projectKey]));
  assert.equal(sidebarScopeForRoute([member], undefined, undefined, JSON.stringify([member.host, member.projectKey])), null);
});

test("searchMatches finds part of a word, whatever its case", () => {
  assert.equal(searchMatches("Orchestrator", "orch"), true);
  assert.equal(searchMatches("Effort project onboarding study", "study"), true);
  assert.equal(searchMatches("Effort project onboarding study", "xyzq"), false);
  assert.equal(searchMatches("anything", ""), true);
});

test("effortSearch finds an effort by its name, its orchestrator or the rows under it", () => {
  const effort = { name: "onboarding", session: "Effort project onboarding study" };
  const home = { orchestrator: "orch", blocks: [{ ...b("orch", "orchestrator"), name: "Orchestrator" }, b("ui-polish", "agent", "ui"), b("dev", "service")] };
  assert.deepEqual(effortSearch(effort, home, "study"), { self: true, blocks: false, loading: false });
  assert.deepEqual(effortSearch(effort, home, "orch"), { self: true, blocks: false, loading: false });
  assert.deepEqual(effortSearch(effort, home, "polish"), { self: false, blocks: true, loading: false });
  assert.deepEqual(effortSearch(effort, home, "dev"), { self: false, blocks: true, loading: false });
  assert.deepEqual(effortSearch(effort, home, "xyzq"), { self: false, blocks: false, loading: false });
  // Not loaded yet: it stays until its board says otherwise.
  assert.deepEqual(effortSearch(effort, null, "xyzq"), { self: false, blocks: false, loading: true });
});

test("effortSearch on a lead looks only at the bursts its Bursts section shows", () => {
  const lead = { name: "Effort lead", session: "Effort lead" };
  const home = { orchestrator: "orch", blocks: [b("orch", "orchestrator"), b("api", "agent", "backend", "orch"), b("zsh", "shell")] };
  assert.equal(effortSearch(lead, home, "api", "quick").blocks, true);
  assert.equal(effortSearch(lead, home, "zsh", "quick").blocks, false);
  assert.equal(effortSearch(lead, home, "zsh").blocks, true);
});
