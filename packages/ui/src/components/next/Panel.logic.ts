// What the new right panel shows, worked out from an effort's board, a block's session and its diff. Pure: no
// DOM, no React.
import type { Block, BlockSession, DiffFile, EffortHome, PR } from "../../shared/effort";
import { statusIn, doneStatus, STATUS_LABEL } from "../../shared/blockStatus.ts";
import { mapLanes, mapRows, TROUBLE_LABEL, type AgentState } from "../../shared/checkoutMap.ts";
import { contextView, splitSubagents } from "../chat/SessionSurface.logic.ts";
import { homeSource } from "../dashboard/CheckoutMap.logic.ts";
import { prStatus } from "../PrStatusIcon.logic.ts";
import type { WorkTone } from "./PanelRows";
import type { PixelStatus } from "./PixelSymbol.logic.ts";
import type { PullRequestState } from "./PullRequestMark";

type Board = Pick<EffortHome, "name" | "host" | "orchestrator" | "blocks" | "inbox" | "prs" | "tickets" | "checkouts">;

export type PanelWork = {
  key: string;
  kind: "ticket" | "pullRequest";
  title: string;
  /** The linked ticket's key, on a pull request's row. */
  ticket?: string;
  reference: string;
  status: string;
  tone: WorkTone;
  /** Where the row's link goes, when it has one. */
  url?: string;
};

function pullRequestWork(pr: PR): PanelWork {
  const kind = prStatus(pr).kind;
  const [status, tone]: [string, WorkTone] =
    kind === "merged" ? ["Merged", "merged"]
    : kind === "closed" ? ["Closed", "plain"]
    : kind === "failed" ? [pr.review === "changes requested" ? "Changes requested" : "Checks failed", "failed"]
    : kind === "ready" ? ["Ready to merge", "needs"]
    : kind === "pending" ? ["Checks running", "plain"]
    : pr.draft ? ["Draft", "plain"]
    : kind === "passed" ? ["Checks passed", "plain"]
    : ["Open", "plain"];
  return { key: pr.url, kind: "pullRequest", title: pr.title, ticket: pr.tickets[0], reference: `#${pr.n}`, status, tone, url: pr.url };
}

const TONE_ORDER: Record<WorkTone, number> = { needs: 0, failed: 1, plain: 2, merged: 3 };

/**
 * The effort's tickets and pull requests. A ticket and a pull request share a row only when the pull request
 * names the ticket; a ticket no pull request names gets its own row, above them. A parent ticket says how its
 * child tickets stand.
 */
export function workRows(home: Pick<Board, "prs" | "tickets">): PanelWork[] {
  const named = new Set(home.prs.flatMap((pr) => pr.tickets));
  const tickets = home.tickets
    .filter((t) => !named.has(t.id))
    .map((t): PanelWork => {
      const counts = new Map<string, number>();
      for (const child of home.tickets) if (child.parent === t.id) counts.set(child.state, (counts.get(child.state) ?? 0) + 1);
      const status = counts.size ? [...counts].map(([state, n]) => `${n} ${state.toLowerCase()}`).join(" · ") : t.state;
      return { key: t.id, kind: "ticket", title: t.title, reference: t.id, status, tone: "plain" };
    });
  const prs = home.prs.map(pullRequestWork).sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);
  return [...tickets, ...prs];
}

/** One block's work: its pull requests, or its ticket alone while it has none. */
export function blockWork(block: Pick<Block, "prs" | "ticket">, home: Pick<Board, "tickets">): PanelWork[] {
  if (block.prs.length) return block.prs.map((pr) => ({ ...pullRequestWork(pr), ticket: pr.tickets[0] ?? block.ticket ?? undefined }));
  if (!block.ticket) return [];
  const ticket = home.tickets.find((t) => t.id === block.ticket);
  return [{ key: block.ticket, kind: "ticket", title: ticket?.title ?? block.ticket, reference: block.ticket, status: ticket?.state ?? "Not loaded", tone: "plain" }];
}

export type VerdictState = "waiting" | "accepted" | "rejected" | "none" | "youAccepted" | "youRejected";

/**
 * How a finished burst's work was judged; null while it has not finished. A verdict nobody's block recorded is
 * yours. One that ended (the burst got new work) no longer counts.
 */
export function verdictView(block: Pick<Block, "id" | "state" | "verdict" | "unfinished" | "reported_done">, home: Pick<Board, "orchestrator" | "inbox">): { state: VerdictState; reason: string } | null {
  const verdict = block.verdict && !block.verdict.stale_at ? block.verdict : null;
  if (verdict) {
    const yours = verdict.by === null;
    const state: VerdictState = verdict.verdict === "accepted" ? (yours ? "youAccepted" : "accepted") : yours ? "youRejected" : "rejected";
    return { state, reason: verdict.text };
  }
  if (!block.reported_done && !doneStatus(statusIn(block, home.inbox))) return null;
  return { state: home.orchestrator && home.orchestrator !== block.id ? "waiting" : "none", reason: "" };
}

export function verdictText(state: VerdictState, reason: string): string {
  const why = reason ? `: ${reason}` : "";
  if (state === "waiting") return "Waiting on the orchestrator";
  if (state === "accepted") return "Accepted by the orchestrator";
  if (state === "youAccepted") return "Accepted by you";
  if (state === "rejected") return `Rejected${why}`;
  if (state === "youRejected") return `Rejected by you${why}`;
  return "Finished, not reviewed";
}

export type LaneView = {
  key: string;
  branch: string;
  /** Hangs under the checkout it came from. */
  fork: boolean;
  finished: boolean;
  /** What is wrong, such as "Two writers". */
  trouble: string;
  /** A quiet fact: uncommitted work, or a burst queued to start here. */
  changes: string;
  pullRequest: PullRequestState | null;
  number: string;
  agents: { id: string; name: string; status: PixelStatus }[];
};

const AGENT_STATUS: Record<AgentState, PixelStatus> = { working: "running", "needs-you": "asks", unfinished: "failed", idle: "waiting", done: "idle" };
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The effort's checkouts as a tree, each fork under the checkout it came from. Finished lanes fold away. */
export function checkoutLanes(home: Board, showFinished: boolean): { lanes: LaneView[]; finished: number; trouble: number } {
  const all = mapLanes([homeSource(home as EffortHome)]);
  const rows = mapRows(all, { effort: home.name, expanded: new Set(all.map((l) => l.key)) });
  const every = rows.flatMap((row): LaneView[] => {
    if (row.kind !== "lane") return [];
    const { lane } = row;
    const { pr, checkout } = lane;
    const pullRequest: PullRequestState | null = !pr || pr.state === "closed" ? null : pr.state === "merged" ? "merged" : pr.ci === "fail" ? "failed" : pr.merge_ready ? "ready" : "open";
    return [{
      key: lane.key,
      branch: checkout.branch ?? lane.name,
      fork: row.depth > 0,
      finished: lane.finished,
      trouble: sentence(lane.trouble.map((t) => TROUBLE_LABEL[t]).join(", ")),
      changes: checkout.changes ? `${checkout.changes} uncommitted` : checkout.queued?.length ? "Queued" : "",
      pullRequest,
      number: pullRequest && pr ? `#${pr.n}` : "",
      agents: lane.agents.map((a) => ({ id: a.id, name: a.name, status: AGENT_STATUS[a.state] })),
    }];
  });
  const lanes = showFinished ? every : every.filter((l) => !l.finished);
  return { lanes, finished: every.length - every.filter((l) => !l.finished).length, trouble: lanes.filter((l) => l.trouble).length };
}

export type Fact = { label: string; value: string; code?: boolean };
export type ContextUse = { used: number; low: boolean };

/** How full the model's context is; null when the harness did not say how large its window is. */
export function contextUse(session: Pick<BlockSession, "context"> | null | undefined): ContextUse | null {
  if (!session?.context) return null;
  const view = contextView(session.context);
  return view.used === null ? null : { used: view.used, low: view.tone !== null };
}

const facts = (rows: [string, string | null | undefined, boolean?][]): Fact[] =>
  rows.flatMap(([label, value, code]) => (value ? [{ label, value, code }] : []));

export type BurstDetails = {
  /** A shell shows its command in place of a task. */
  shell: boolean;
  text: string;
  /** When it counts as done; "" for a block that was not started as a burst. */
  finish: string;
  work: PanelWork[];
  context: ContextUse | null;
  subagents: { id: string; name: string; model: string | null }[];
  finishedSubagents: number;
  setup: Fact[];
  /** Shell only: the first port its command listens on. */
  port: number | null;
};

/** A burst's or a shell's Details tab. */
export function burstDetails(block: Block, home: Pick<Board, "blocks" | "tickets">, session: BlockSession | null): BurstDetails {
  const shell = block.role !== "agent" && block.role !== "orchestrator";
  const subagents = splitSubagents(session?.subagents ?? []);
  const parent = block.parent ? home.blocks.find((b) => b.id === block.parent)?.name : null;
  return {
    shell,
    text: shell ? block.name : block.task || block.now,
    finish: block.until ? `Until ${block.until}${block.checks.length ? `, with checks: ${block.checks.join(", ")}` : ""}` : "",
    work: blockWork(block, home),
    context: contextUse(session),
    subagents: subagents.running.map((s) => ({ id: s.id, name: s.name, model: s.model })),
    finishedSubagents: subagents.rest.length,
    setup: facts([
      ["Started by", parent],
      ["Profile", block.profile],
      ["Model", session?.model],
      ["Folder", block.cwd, true],
      ["Branch", block.branch, true],
      ["Brief", block.brief, true],
      ["Report", block.report, true],
    ]),
    port: shell ? (block.ports[0] ?? null) : null,
  };
}

export type EffortDetails = { status: string; task: string; rows: Fact[]; context: ContextUse | null };

/** The orchestrator's Details tab: its own block. */
export function effortDetails(block: Block, home: Pick<Board, "inbox" | "tickets" | "checkouts">, session: BlockSession | null): EffortDetails {
  const ticket = home.tickets.find((t) => t.id === block.ticket);
  const checkout = home.checkouts?.find((c) => c.path === block.checkout);
  return {
    status: STATUS_LABEL[statusIn(block, home.inbox)],
    task: block.task || block.now,
    rows: facts([
      ["Ticket", block.ticket ? `${block.ticket}${ticket ? ` ${ticket.title}` : ""}` : null],
      ["Checkout", checkout?.branch ?? block.branch, true],
      ["Model", session?.model],
      ["Changes", checkout ? (checkout.changes ? `${checkout.changes} uncommitted` : checkout.changes === 0 ? "None" : null) : null],
    ]),
    context: contextUse(session),
  };
}

export type FileView = { path: string; name: string; folder: string; added?: number; removed?: number; change: "edited" | "new" | "deleted" };

export function fileView(file: Pick<DiffFile, "path" | "status" | "additions" | "deletions">): FileView {
  const cut = file.path.lastIndexOf("/");
  return {
    path: file.path,
    name: file.path.slice(cut + 1),
    folder: cut < 0 ? "" : file.path.slice(0, cut),
    added: file.additions || undefined,
    removed: file.deletions || undefined,
    change: file.status === "added" ? "new" : file.status === "deleted" ? "deleted" : "edited",
  };
}

export type DiffRow = { number: number; change: "same" | "added" | "removed"; code: string };

/** A file's unified diff as numbered lines: the new file's number, and the old file's on a removed line. */
export function parsePatch(patch: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let before = 0;
  let after = 0;
  let inside = false;
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      inside = true;
    } else if (!inside || line.startsWith("\\")) continue;
    else if (line.startsWith("+")) rows.push({ number: after++, change: "added", code: line.slice(1) });
    else if (line.startsWith("-")) rows.push({ number: before++, change: "removed", code: line.slice(1) });
    else {
      rows.push({ number: after++, change: "same", code: line.slice(1) });
      before++;
    }
  }
  return rows;
}
