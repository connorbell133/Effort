// What the new sidebar shows, worked out from the portfolio and an effort's board. Pure: no DOM, no React.
import type { Block, EffortHome, EffortSummary, InboxItem } from "../../shared/effort";
import { doneReport, unreadCompletion, type CompletionVisit } from "../../lib/blockSeen.logic.ts";
import { blockHierarchy, finished, rowPr } from "../../lib/blocks.ts";
import { effortState } from "../../lib/effortState.logic.ts";
import { actionable, attentionCount } from "../../lib/notifications.logic.ts";
import { statusIn, type BlockStatus } from "../../shared/blockStatus.ts";
import { prStatus } from "../PrStatusIcon.logic.ts";
import { effortActivity, projectLeadTree, sidebarTree, type SidebarProject } from "../Sidebar.logic.ts";
import type { PixelStatus } from "./PixelSymbol.logic.ts";
import type { PullRequestState } from "./PullRequestMark";

export type SidebarRow = {
  /** The block's id; for an effort or Team lead row, its orchestrator's id (null while it has none). */
  id: string | null;
  kind: "burst" | "effort" | "lead" | "shell";
  status: PixelStatus;
  name: string;
  /** The second line: only for a row that asks or failed. */
  note?: string;
  /** The burst that started it, when that is not the orchestrator. */
  owner?: string;
  port?: string;
  pullRequest: PullRequestState | null;
  /** null: every agent in the effort runs the same harness, so the mark would say nothing. */
  harness: string | null;
  /** A question waiting on you: the row is drawn as an ask card. reply: it takes a typed answer. */
  ask?: { question: string; reply: boolean };
  /** What closing it is called; absent when it cannot be closed here. */
  close?: "Retire" | "Stop";
  /** Finished since you last opened it. */
  unread: boolean;
};

/** done and accepted read as unseen until opened, then idle; a live block that is not working is waiting. */
export function pixelStatus(status: BlockStatus, unread: boolean): PixelStatus {
  if (status === "needs-you") return "asks";
  if (status === "working") return "running";
  if (status === "unfinished" || status === "exited") return "failed";
  if (status === "done" || status === "accepted") return unread ? "unseen" : "idle";
  return "waiting";
}

function pullRequestState(b: Pick<Block, "prs">): PullRequestState | null {
  const pr = rowPr(b) ?? b.prs?.find((p) => p.state === "merged");
  if (!pr) return null;
  const kind = prStatus(pr).kind;
  return kind === "merged" || kind === "failed" || kind === "ready" ? kind : kind === "closed" ? null : "open";
}

const STATUS_ORDER: Record<PixelStatus, number> = { asks: 0, failed: 1, running: 2, unseen: 3, waiting: 4, idle: 5 };

/**
 * The rows under an effort or the Team lead. `rows`: bursts in status order, a burst's own bursts right after it
 * at the same indent and named by `owner`. `finished`: bursts with nothing left to do, folded away unless one is
 * unread, open (`activeId`) or found by the search. `shells`: services and shells. topLevel: leave out bursts
 * started by another burst, unless one needs you or is open.
 */
export function burstRows(
  home: Pick<EffortHome, "blocks" | "orchestrator" | "inbox">,
  opts: { visitedAt: CompletionVisit; activeId?: string | null; query?: string; topLevel?: boolean; lead?: boolean },
): { rows: SidebarRow[]; finished: SidebarRow[]; shells: SidebarRow[] } {
  const blocks = opts.lead ? projectLeadTree(home.blocks, home.orchestrator).quick : home.blocks;
  const { orchestrator, agents, groups } = sidebarTree(blocks, home.orchestrator);
  const recorders = groups.find((g) => g.key === "recorders")?.blocks ?? [];
  const bursts = [...agents, ...recorders];
  const harnesses = new Set([orchestrator, ...bursts].map((b) => b?.harness).filter(Boolean));
  const names = new Map(home.blocks.map((b) => [b.id, b.name]));
  const owner = (b: Block) => (b.parent && b.parent !== home.orchestrator ? names.get(b.parent) : undefined);
  const matches = (b: Block) => !opts.query || b.name.toLowerCase().includes(opts.query);

  const row = (b: Block): SidebarRow => {
    const report = doneReport(home.inbox, b.id);
    const unread = unreadCompletion(b, report, opts.visitedAt(b.id, report));
    const status = statusIn(b, home.inbox);
    const ask = home.inbox.find((i) => i.block === b.id && i.kind === "ask");
    const merge = home.inbox.find((i) => i.block === b.id && i.kind === "merge" && actionable(i));
    return {
      id: b.id,
      kind: "burst",
      status: pixelStatus(status, unread),
      name: b.name,
      note: ask ? undefined : merge ? "Ready to merge" : status === "unfinished" ? (b.unfinished ?? undefined) : status === "exited" ? "Exited" : undefined,
      owner: owner(b),
      pullRequest: pullRequestState(b),
      harness: harnesses.size > 1 ? b.harness : null,
      ask: ask ? { question: ask.text, reply: !ask.prompt } : undefined,
      close: "Retire",
      unread,
    };
  };

  const { childrenOf } = blockHierarchy(bursts);
  const rows: SidebarRow[] = [];
  const done: SidebarRow[] = [];
  const walk = (parent: string | null, depth: number) => {
    const kids = childrenOf(parent).map((b) => ({ b, r: row(b) }));
    kids.sort((x, y) => STATUS_ORDER[x.r.status] - STATUS_ORDER[y.r.status]);
    for (const { b, r } of kids) {
      const pinned = r.status === "asks" || b.id === opts.activeId;
      const hidden = !matches(b) || (!!opts.topLevel && depth > 0 && !pinned && !opts.query);
      if (!hidden) (finished(b, home.inbox) && !r.unread && !pinned && !opts.query ? done : rows).push(r);
      walk(b.id, depth + 1);
    }
  };
  walk(null, 0);

  const shells = groups
    .filter((g) => g.key !== "recorders")
    .flatMap((g) => g.blocks)
    .filter(matches)
    .map((b): SidebarRow => ({
      id: b.id,
      kind: "shell",
      status: b.state === "working" ? "running" : b.state === "exited" ? "failed" : "idle",
      name: b.name,
      owner: owner(b),
      port: b.ports[0] ? `:${b.ports[0]}` : undefined,
      pullRequest: null,
      harness: null,
      close: "Stop",
      unread: false,
    }));
  return { rows, finished: done, shells };
}

/**
 * An effort's own row, or the Team lead's, from its portfolio summary. open: its bursts show under it, so they
 * speak for themselves and the note stays for the orchestrator's own question or a problem.
 */
export function effortRow(effort: EffortSummary, opts: { visitedAt: CompletionVisit; open: boolean; lead?: boolean }): SidebarRow {
  const gone = effortState(effort) === "gone";
  const activity = effortActivity(effort, opts.visitedAt);
  const status: PixelStatus = gone || activity === "problems" ? "failed"
    : activity === "needs-you" ? "asks" : activity === "working" ? "running" : activity === "unread" ? "unseen" : "waiting";
  return {
    id: effort.orchestrator,
    kind: opts.lead ? "lead" : "effort",
    status,
    name: opts.lead ? "Team lead" : effort.session,
    note: status === "failed" ? (gone ? "Session gone" : effort.problems[0]) : status === "asks" ? askNote(effort, opts.open) : undefined,
    pullRequest: null,
    harness: null,
    unread: status === "unseen",
  };
}

function askNote(effort: EffortSummary, open: boolean): string | undefined {
  const items = (effort.inbox ?? []).filter(actionable);
  const own = items.find((i) => i.kind === "ask" && i.block === effort.orchestrator);
  if (own) return own.text;
  if (open) return undefined;
  const name = (i: InboxItem) => effort.activity?.find((b) => b.id === i.block)?.name ?? i.title;
  if (items.length === 1) return items[0]!.kind === "merge" ? `${name(items[0]!)} is ready to merge` : `${name(items[0]!)} is asking`;
  return `${attentionCount(effort)} need you`;
}

/** What needs you and what has a problem across a project: the line under its name, and its line in the picker. */
export function projectCounts(project: SidebarProject): { needsYou: number; failed: number; text: string } {
  const all = [...(project.lead ? [project.lead] : []), ...project.efforts];
  const needsYou = all.reduce((n, e) => n + attentionCount(e), 0);
  const failed = all.filter((e) => e.problems.length > 0 || effortState(e) === "gone").length;
  const text = [needsYou ? `${needsYou} need${needsYou === 1 ? "s" : ""} you` : "", failed ? `${failed} failed` : ""].filter(Boolean).join("  ·  ");
  return { needsYou, failed, text };
}
