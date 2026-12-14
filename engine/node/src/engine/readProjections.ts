import type { BoardRevision, EffortHome } from "../shared/effort.ts";
import type { BoardDetails, CheckoutTreeRow, PortfolioPrograms, ProjectionBlock, ProjectionTicket } from "../shared/projectionProtocol.ts";
import { mapLanes, mapRows } from "../shared/checkoutMap.ts";
import { ticketTable } from "./blockControl.ts";
import type { Bag } from "./core.ts";
import { mapSource } from "./model.ts";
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
    placed: !!block.placed,
  };
}

function checkoutTree(data: Bag): CheckoutTreeRow[] {
  const lanes = mapLanes([mapSource(data)]);
  const names = new Map(lanes.map(lane => [lane.key, lane.name]));
  return mapRows(lanes).map(row => {
    const position = { key: row.key, depth: row.depth, rails: row.rails, last: row.last };
    if (row.kind === "fold") return { ...position, kind: "fold", parentKey: row.parentKey, count: row.count };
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

/** Copy the fields read by terminal clients before a later layout patch changes the live model in place. */
export function boardDetails(data: Bag, home: EffortHome & { revision: BoardRevision }): BoardDetails {
  return structuredClone({
    revision: home.revision, session: data.session, sessionId: data.sid, engine: home.engine ?? null,
    blocks: data.blocks.map(blockDetails), agents: data.agent_blocks.map(({ id }: Bag) => id),
    asks: data.asks.map(({ id }: Bag) => id), done: data.done.map(({ id }: Bag) => id),
    merge: data.merge.map(({ url, tickets }: Bag) => ({ url, tickets })),
    progress: data.progress.map(({ id, title, children }: Bag) => ({
      id, title, children: children.map(({ id, stage, title }: Bag) => ({ id, stage, title: title || "" })),
    })),
    tickets: ticketTable(home.tickets, data.blocks) as ProjectionTicket[],
    checkouts: home.checkouts ?? [], checkoutTree: checkoutTree(data), prsStale: data.prs_stale ?? null,
  });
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
