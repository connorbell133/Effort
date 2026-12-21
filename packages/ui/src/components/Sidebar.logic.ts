// Ported from t3code apps/web/src/components/Sidebar.logic.ts: only the tree order, filter and sort rex-effort needs.
import type { ActivityBlock, Block, EffortHome, EffortSummary, InboxItem, NewEffort } from "../shared/effort";

import { doneReport, unreadCompletion, type CompletionVisit } from "../lib/blockSeen.logic.ts";
import { effortAttentionSummary } from "../lib/notifications.logic.ts";
import { doneStatus, inboxFlags, statusIn, type BlockStatus } from "../shared/blockStatus.ts";
import { blockHierarchy, blockTitle, finished, hasChat, isBurst } from "../lib/blocks.ts";

export type GroupKey = "services" | "shells" | "recorders";
export type SidebarGroupRows = { key: GroupKey; label: string; blocks: Block[] };

const GROUPS: ReadonlyArray<{ key: GroupKey; label: string; roles: readonly Block["role"][] }> = [
  { key: "services", label: "Services", roles: ["service"] },
  { key: "shells", label: "Shells", roles: ["shell"] },
  { key: "recorders", label: "Recorders", roles: ["recorder"] },
];

/**
 * An effort's sidebar: its orchestrator first (the dashboard lists it too, so a new effort never reads "No blocks"),
 * one Agents section (bursts and agents started by hand, every block with a chat or a profile) and the other blocks
 * by role. The cockpit is no row (the dashboard is the Board).
 */
export function sidebarTree(
  blocks: readonly Block[],
  orchestratorId: string | null,
): { orchestrator: Block | null; agents: Block[]; groups: SidebarGroupRows[] } {
  const orch = blocks.find((b) => b.id === orchestratorId);
  const rest = blocks
    .filter((b) => b.id !== orchestratorId)
    .map((b) => {
      const name = blockTitle(b, orch);
      return name === b.name ? b : { ...b, name };
    });
  const agents = rest.filter((b) => hasChat(b) || isBurst(b));
  const groups = GROUPS.map(({ key, label, roles }) => ({
    key,
    label,
    blocks: rest.filter((b) => !agents.includes(b) && roles.includes(b.role)),
  })).filter((g) => g.blocks.length > 0);
  return { orchestrator: orch ?? null, agents, groups };
}

export function unreadAgentIds(
  agents: readonly Block[],
  inbox: readonly InboxItem[],
  visitedAt: CompletionVisit,
): Set<string> {
  return new Set(agents.filter((b) => {
    const report = doneReport(inbox, b.id);
    return unreadCompletion(b, report, visitedAt(b.id, report));
  }).map((b) => b.id));
}

/** A block needs you: an actionable ask or merge decision for it is in the inbox (shared/blockStatus). */
export const needsYou = (b: Pick<Block, "id">, inbox: readonly InboxItem[]) => inboxFlags(inbox, b.id).asks;

// Keep the persisted active value for the Open label.
export type AgentShow = "active" | "working" | "needs-you" | "all";
export type AgentSort = "status" | "recent" | "name";
export type AgentRow = { block: Block; depth: number; receded: boolean };

export const burstRestFoldKey = (sectionKey: string, show: AgentShow) => JSON.stringify([sectionKey, show]);

/** Status order: needs you, working, other (idle, unfinished), done, exited. */
const STATUS_RANK: Record<BlockStatus, number> = { "needs-you": 0, working: 1, unfinished: 2, idle: 2, done: 3, accepted: 3, exited: 4 };
const statusRank = (b: Block, inbox: readonly InboxItem[]) => STATUS_RANK[statusIn(b, inbox)];
const time = (iso: string | null) => (iso ? Date.parse(iso) : 0);

/**
 * The Agents section's rows: filtered by the Show preset (or the search, which turns it off), nested by `parent`,
 * siblings sorted. Never hidden: the route's block, a block that needs you, and an ancestor of a shown block (kept,
 * receded, not counted). `rest`: the blocks the preset leaves out (Open: the finished ones), flat and sorted, for the
 * section's Completed fold; `hidden` is their count.
 */
export function agentRows(
  agents: readonly Block[],
  opts: {
    inbox: readonly InboxItem[];
    show: AgentShow;
    sort: AgentSort;
    query: string;
    activeId: string | null;
    /** Finished since you last opened it (lib/blockSeen): stays under Open or Working until read. */
    unread?: (b: Block) => boolean;
  },
): { rows: AgentRow[]; hidden: number; rest: Block[] } {
  const { parentOf, childrenOf } = blockHierarchy(agents);
  const ny = new Map(agents.map((b) => [b.id, needsYou(b, opts.inbox)]));
  const completed = new Set(finishedAgents(agents, opts.inbox).map((b) => b.id));
  const active = (b: Block) => !!opts.unread?.(b) || (!completed.has(b.id) && !finished(b, opts.inbox));
  const selfShown = (b: Block, show: AgentShow) =>
    opts.query
      ? b.name.toLowerCase().includes(opts.query)
      : show === "all" || b.id === opts.activeId || ny.get(b.id)! || (show === "active" && active(b))
        || (show === "working" && (statusIn(b, opts.inbox) === "working" || !!opts.unread?.(b)));
  const visible = (show: AgentShow) => {
    const self = new Set(agents.filter((b) => selfShown(b, show)).map((b) => b.id));
    const kept = new Set(self);
    for (const id of self) for (let p = parentOf.get(id); p && !kept.has(p); p = parentOf.get(p)) kept.add(p);
    return { self, kept };
  };
  const { self, kept } = visible(opts.show);
  const compare: (a: Block, b: Block) => number =
    opts.sort === "name"
      ? (a, b) => a.name.localeCompare(b.name)
      : opts.sort === "recent"
        ? (a, b) => time(b.since) - time(a.since)
        : (a, b) => statusRank(a, opts.inbox) - statusRank(b, opts.inbox);
  const rows: AgentRow[] = [];
  const walk = (parent: string | null, depth: number) => {
    const kids = childrenOf(parent).filter((b) => kept.has(b.id)).sort(compare);
    for (const b of kids) {
      rows.push({ block: b, depth, receded: !self.has(b.id) });
      walk(b.id, depth + 1);
    }
  };
  walk(null, 0);
  const rest = opts.query ? [] : agents.filter((b) => !kept.has(b.id)).sort(compare);
  return { rows, hidden: rest.length, rest };
}

/** A sidebar search term matches a name anywhere in it, part of a word included ("orch" finds "Orchestrator"). */
export const searchMatches = (text: string, query: string) => !query || text.toLowerCase().includes(query);

/**
 * What a search finds in one effort, so a folder with nothing to show leaves the list. `self`: its own row matches
 * (its name, session or orchestrator; the orchestrator is no row of its own). `blocks`: rows under it match, as the
 * folder names them (a lead, `quick`, shows only its bursts). `loading`: its board is not here yet, so it stays.
 */
export function effortSearch(
  effort: Pick<EffortSummary, "name" | "session">,
  home: Pick<EffortHome, "blocks" | "orchestrator"> | null,
  query: string,
  mode: "effort" | "quick" = "effort",
): { self: boolean; blocks: boolean; loading: boolean } {
  const orch = home?.blocks.find((b) => b.id === home.orchestrator);
  const self = searchMatches(`${effort.name}\n${effort.session}\n${orch ? `${orch.name}\norchestrator` : ""}`, query);
  if (!home) return { self, blocks: false, loading: true };
  const { agents, groups } = sidebarTree(mode === "quick" ? projectLeadTree(home.blocks, home.orchestrator).quick : home.blocks, home.orchestrator);
  const rows = mode === "quick" ? agents : [...agents, ...groups.flatMap((g) => g.blocks)];
  return { self, blocks: rows.some((b) => searchMatches(b.name, query)), loading: false };
}

/** What closing a block is called: an agent or recorder is retired, a service or shell stopped; null = not closable here. */
export const closeVerb = (b: Pick<Block, "role">): "Retire" | "Stop" | null =>
  b.role === "agent" || b.role === "recorder" ? "Retire" : b.role === "service" || b.role === "shell" ? "Stop" : null;

/** Agents that finished and have nothing left for you: Done or Accepted (shared/blockStatus) with no open PR. */
export const finishedAgents = (agents: readonly Block[], inbox: readonly InboxItem[]) =>
  agents.filter((b) => b.role === "agent" && doneStatus(statusIn(b, inbox)) && finished(b, inbox));

/** Project identity is host-qualified; summaries without an identity stay ungrouped. */
export type SidebarProject = { key: string; host: string; name: string; lead: EffortSummary | null; efforts: EffortSummary[] };
export function projectGroups(efforts: readonly EffortSummary[]) {
  const projects = new Map<string, SidebarProject>();
  const ungrouped: EffortSummary[] = [];
  const order = (a: EffortSummary, b: EffortSummary) => a.session.localeCompare(b.session) || a.name.localeCompare(b.name);
  for (const e of [...efforts].sort(order)) {
    if (!e.projectKey) { ungrouped.push(e); continue; }
    const key = JSON.stringify([e.host, e.projectKey]);
    let project = projects.get(key);
    if (!project) {
      project = { key, host: e.host, name: e.projectName || e.projectKey, lead: null, efforts: [] };
      projects.set(key, project);
    }
    // A duplicate lead stays accessible as its own effort rather than losing its blocks.
    if (e.isProjectLead && (!project.lead || (e.projectLeadGeneration ?? 0) > (project.lead.projectLeadGeneration ?? 0))) {
      if (project.lead) project.efforts.push(project.lead);
      project.lead = e;
    }
    else project.efforts.push(e);
  }
  return { projects: [...projects.values()].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key)), ungrouped };
}

/** Why an effort stays under Active only, or null: it has a problem, needs you, has a block working, or an unread report. */
export function effortActivity(effort: EffortSummary, visitedAt: CompletionVisit): "problems" | "needs-you" | "working" | "unread" | null {
  if (effort.archived) return null;
  if (effort.problems.length) return "problems";
  const attention = effortAttentionSummary(effort, visitedAt);
  if (attention.actionable > 0) return "needs-you";
  if (effort.activity?.some((b) => b.state === "working")) return "working";
  if (attention.unread > 0) return "unread";
  // A block Rex marks done without a DONE report is an unread completion too, until you look at it.
  const inbox = effort.inbox ?? [];
  return effort.activity?.some((b) => {
    const report = doneReport(inbox, b.id);
    return !report && unreadCompletion(b, report, visitedAt(b.id, report));
  }) ? "unread" : null;
}

/** The efforts the Active only filter keeps: anything working, needing you or with a problem (and unread reports). */
export const activeEfforts = (efforts: readonly EffortSummary[], visitedAt: CompletionVisit) =>
  efforts.filter((e) => effortActivity(e, visitedAt) !== null);

/** Deep links select their host-qualified project, or the shelf that owns an ungrouped/archived session. */
export function sidebarScopeForRoute(efforts: readonly EffortSummary[], host: string | undefined, name: string | undefined, projectKey?: string) {
  const effort = projectKey ? efforts.find((e) => e.projectKey === projectKey && !e.archived) : efforts.find((e) => e.host === host && e.name === name);
  return !effort ? null : effort.archived ? "*archived" : effort.projectKey ? JSON.stringify([effort.host, effort.projectKey]) : "*sessions";
}

export function projectLocation(project: SidebarProject) {
  const key = project.lead?.projectKey ?? project.efforts[0]?.projectKey ?? "";
  try {
    const identity: unknown = JSON.parse(key);
    if (Array.isArray(identity) && typeof identity[1] === "string") return identity[1];
  } catch { /* Legacy identities can be plain checkout paths. */ }
  return key;
}

/** Null parents are direct orchestrator bursts in legacy records; hand-started agents stay on the lead's Board. */
export function projectLeadTree(blocks: readonly Block[], orchestrator: string | null) {
  const quick = new Set(blocks.filter((b) => b.id !== orchestrator && b.profile != null && (b.parent === null || b.parent === orchestrator)).map((b) => b.id));
  for (let before = -1; before !== quick.size;) {
    before = quick.size;
    for (const b of blocks) if (b.profile != null && b.parent && quick.has(b.parent)) quick.add(b.id);
  }
  return { quick: blocks.filter((b) => quick.has(b.id)), other: blocks.filter((b) => !quick.has(b.id)) };
}

/** A new lead opens its conversation immediately, before the portfolio's next refresh. */
export async function projectLeadRoute(
  made: NewEffort,
  memberHost: string,
  board: (name: string) => Promise<Pick<EffortHome, "orchestrator"> | null>,
) {
  const block = made.orchestrator ?? (await board(made.name))?.orchestrator;
  if (!block) throw new Error("The team lead is still starting. Open Team lead again in a moment.");
  return { host: made.host ?? memberHost, effort: made.name, block };
}
