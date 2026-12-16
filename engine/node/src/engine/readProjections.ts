import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { checks } from "./gitinfo.ts";
import { history, idle, recorderLog } from "./recorder.ts";
import { briefs } from "./tickets.ts";
import type { BoardRevision, EffortHome } from "../shared/effort.ts";
import type { BoardDetails, BoardPrDetails, CheckoutTreeRow, PortfolioPrograms, ProjectionBlock, ProjectionPr, ProjectionTicket } from "../shared/projectionProtocol.ts";
import { availableActions, laneActions } from "../shared/checkoutActions.ts";
import { schema } from "./args.ts";
import { mapLanes, mapRows, type Lane } from "../shared/checkoutMap.ts";
import { ticketTable } from "./blockControl.ts";
import type { Bag } from "./core.ts";
import { boardQuestionKey, mapSource, statusOf } from "./model.ts";
import { verdictMark } from "./verdicts.ts";

function blockDetails(block: Bag): ProjectionBlock {
  const verdict = block.verdict;
  return {
    id: block.id, name: block.name, folder: block.folder, role: block.role, state: block.state || "",
    since: block.since || null, tickets: block.tickets ?? [], task: block.task || "",
    prs: block.prs.map(({ repo, n }: Bag) => ({ repo, n })),
    holds: block.holds ?? [], ports: block.ports ?? [], shared: block.shared ?? [],
    question: block.question || "", done: block.done || "", unfinished: block.unfinished || "", now: block.now || "",
    verdict: verdict && { verdict: verdict.verdict, text: verdict.text || "",
      ...(verdict.stale_at && { stale_at: verdict.stale_at }) } || null,
    decision: verdictMark(block),
    placed: !!block.placed, app: block.app ?? null, cwd: block.cwd || "", signalAt: block.signal?.at ?? null,
    ...(block.question && { questionKey: boardQuestionKey(block) }),
  };
}

const supportedCheckoutActions = availableActions(Object.keys(schema));
export const boardCheckoutLanes = (data: Bag) => mapLanes([mapSource(data)]);

export function checkoutTree(lanes: Lane[], expanded?: ReadonlySet<string>): CheckoutTreeRow[] {
  const names = new Map(lanes.map(lane => [lane.key, lane.name]));
  return mapRows(lanes, { expanded }).map(row => {
    const position = { key: row.key, depth: row.depth, rails: row.rails, last: row.last };
    if (row.kind === "fold") return { ...position, kind: "fold", parentKey: row.parentKey, count: row.count, open: row.open };
    const { lane } = row, { checkout } = lane;
    return {
      ...position, kind: "checkout", name: lane.name, path: checkout.path, host: lane.host, checkoutKind: checkout.kind,
      origin: lane.origin, parent: names.get(lane.parentKey ?? "") ?? checkout.parent, base: checkout.base,
      branch: checkout.branch, missing: checkout.missing, changes: checkout.changes,
      pr: lane.pr && { n: lane.pr.n, state: lane.pr.state, ci: lane.pr.ci, merge_ready: lane.pr.merge_ready },
      trouble: lane.trouble, agents: lane.agents.map(({ id, name, role, state }) => ({ id, name, role, state })), finished: lane.finished,
    };
  });
}

function prDetails(pr: Bag, compare: Bag): ProjectionPr {
  return {
    repo: pr.repo, n: pr.n, url: pr.url, title: pr.title || "", tickets: pr.tickets ?? [], state: pr.state || "",
    ci: pr.ci || "", review: pr.review || "", cell: pr.cell || "", recent: !!pr.recent, block: pr.block?.id ?? null,
    branch: pr.branch || "", head: pr.head || "", worktree: pr.worktree ?? null,
    proof: pr.rec && { url: pr.rec.url, sha: pr.rec.sha } || null,
    changed: (pr.rec && compare[pr.repo + ":" + pr.rec.sha + ".." + pr.head]) || [],
    linear: (pr.linear || []).map((ticket: Bag) => ticket.name),
  };
}

/** Copy the fields read by terminal clients before a later layout patch changes the live model in place. */
export function boardDetails(data: Bag, home: EffortHome & { revision: BoardRevision }, lanes = boardCheckoutLanes(data)): BoardDetails {
  const checkouts = home.checkouts ?? [], status = statusOf(data);
  return structuredClone({
    revision: home.revision, session: data.session, sessionId: data.sid, engine: home.engine ?? null,
    blocks: data.blocks.map((block: Bag) => ({ ...blockDetails(block), status: status(block) })), agents: data.agent_blocks.map(({ id }: Bag) => id),
    asks: data.asks.map(({ id }: Bag) => id), done: data.done.map(({ id }: Bag) => id),
    prs: data.prs.map((pr: Bag) => prDetails(pr, data.compare)),
    merge: data.merge.map(({ url, tickets }: Bag) => ({ url, tickets })),
    progress: data.progress.map(({ id, title, children }: Bag) => ({
      id, title, children: children.map(({ id, stage, title, pr }: Bag) => ({ id, stage, title: title || "", pr: pr?.url ?? null })),
    })),
    tickets: ticketTable(home.tickets, data.blocks) as ProjectionTicket[],
    checkouts, checkoutTree: checkoutTree(lanes), prsStale: data.prs_stale ?? null,
    checkoutActions: Object.fromEntries(checkouts.map(checkout => [checkout.path,
      laneActions(checkout, supportedCheckoutActions).map(({ id, label, description, needsName, confirm }) => ({
        id, label, description, needsName, confirm,
      })),
    ])),
    theme: data.cfg.theme, workSources: home.workSources,
    recorder: data.recorder && {
      request: data.recorder.request, auto: !!data.recorder.auto, setup: data.recorder.setup, repos: data.recorder.repos,
      idle: idle(data.recorders).map(b => b.id),
    },
  });
}

/** Keep the original closed block shape for v1 clients that did not ask for block status. */
export function withoutBlockStatus(details: BoardDetails): BoardDetails {
  return { ...details, blocks: details.blocks.map(({ status: _status, ...block }) => block) };
}

type RexReader = (op: string, params: Bag) => Promise<Bag>;

function inventory(value: unknown, field: string): Bag[] {
  if (Array.isArray(value)) {
    if (value.every(row => row && typeof row[field] === "string")) return value;
  } else if (value && typeof value === "object" && !Object.keys(value).length) {
    // Rex encodes an empty Lua table as an object.
    return [];
  }
  throw Error("Invalid Rex inventory");
}

export async function sessionInventory(read: RexReader): Promise<Bag[]> {
  return inventory((await read("call", { method: "session.list", args: {} })).sessions, "session_id");
}

export async function blockInventory(read: RexReader, session: string): Promise<Bag[]> {
  return inventory((await read("call", { method: "session.list_blocks", args: { session_id: session } })).blocks, "block_id");
}

export async function portfolioPrograms(read: RexReader): Promise<PortfolioPrograms[]> {
  const rows: PortfolioPrograms[] = [];
  for (const session of await sessionInventory(read)) {
    const counts = new Map<string, number>();
    let blocks: Bag[];
    try { blocks = await blockInventory(read, session.session_id); }
    catch { continue; } // A session can disappear between the two inventories.
    for (const { block_id: block } of blocks) {
      try {
        const { records } = await read("block", { block, method: "program_status" });
        if (!Array.isArray(records) || !records.length) continue;
        const state = records.some(r => r.state === "blocked") ? "blocked" : records[0].state || "";
        counts.set(state, (counts.get(state) ?? 0) + 1);
      } catch { /* A block may have closed or have no program status. */ }
    }
    rows.push({ session: session.label, counts: Object.fromEntries(counts) });
  }
  return rows;
}

export async function boardPrDetails(cfg: Bag, pr: ProjectionPr): Promise<BoardPrDetails> {
  const local = briefs(cfg.tickets_dir);
  const texts: string[] = [], designFiles = new Set<string>();
  for (const id of pr.tickets) {
    const brief = local[id];
    if (!brief) continue;
    texts.push(brief.text);
    for (const [name] of brief.text.matchAll(/[\w.-]+\.(?:html|png|pdf|fig)\b/g)) {
      for (const folder of [dirname(brief.path), dirname(dirname(brief.path))]) {
        const path = join(folder, name);
        if (existsSync(path)) designFiles.add(path);
      }
    }
  }
  return { checks: await checks(pr) as BoardPrDetails["checks"], briefs: texts, designFiles: [...designFiles] };
}

export async function recordingHistory(cfg: Bag, data: Bag, readScreen: (block: string) => Promise<string>): Promise<string[][]> {
  if (!data.recorder) return [];
  const screens = new Map<string, string>();
  const recorders = data.recorders as Bag[];
  const prs = data.prs as Bag[];
  for (const { id } of recorders) {
    try { screens.set(id, await readScreen(id)); } catch { /* A disappeared recorder still has its saved log. */ }
  }
  return history(data.recorder, recorders, id => screens.get(id) ?? "", prs, recorderLog(cfg));
}
