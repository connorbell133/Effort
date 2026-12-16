// The checkout map: every checkout of the repositories one or more efforts work in, as a tree of lanes. A lane is a
// checkout, not a commit: a fork hangs under the checkout it was made from (its `parent`), any other checkout under its
// repository's main checkout (off its base). Each lane's tip carries its branch, uncommitted paths, PR and checks, the
// agents working there and what is wrong with it. One model for the app's map, `rex-effort board` and the terminal
// Board. Pure: no DOM, no Node.
import type { Block, Checkout } from "./effort.ts";
import { blockStatus, type StatusBlock } from "./blockStatus.ts";

/** One effort's part of the map: its checkouts, its blocks, its PRs (for checks) and the blocks that need the human. */
export interface MapSource {
  effort: string;
  host?: string; // "local" when absent
  checkouts: Checkout[];
  blocks: (Pick<Block, "id" | "name" | "role" | "state"> & Partial<Pick<Block, "unfinished" | "verdict">>)[];
  prs: { url: string; state: string; ci?: string | null; merge_ready?: boolean }[];
  asks: string[]; // ids of blocks that need the human (an open ask)
  reported?: string[]; // ids of blocks with a DONE report in the inbox
}

export type AgentState = "working" | "needs-you" | "unfinished" | "idle" | "done";
export interface MapAgent {
  id: string;
  name: string;
  effort: string;
  host: string;
  state: AgentState;
  role: "writer" | "helper";
}

export type Trouble = "missing" | "two-writers" | "orphan";
export const TROUBLE_LABEL: Record<Trouble, string> = { missing: "missing", "two-writers": "two writers", orphan: "orphan" };

export interface Lane {
  key: string; // host + path: two hosts can hold the same path
  host: string;
  checkout: Checkout;
  name: string; // the checkout's folder name
  efforts: string[]; // the efforts whose blocks or bursts know this checkout
  madeIn: string | null; // the effort whose burst made it: the one that can merge it back or abandon it
  parentKey: string | null;
  /** How it hangs under its parent: forked from that checkout, made off a base, or a root (a main checkout). */
  origin: "fork" | "base" | "root";
  agents: MapAgent[];
  pr: { n: number; url: string; state: string; ci: string | null; merge_ready: boolean } | null;
  trouble: Trouble[];
  /** Its PR is merged or closed and nobody works there any more: faded and folded under its parent. */
  finished: boolean;
}

export type MapRow =
  | { kind: "lane"; key: string; lane: Lane; depth: number; last: boolean; rails: boolean[] }
  | { kind: "fold"; key: string; parentKey: string; count: number; open: boolean; depth: number; last: boolean; rails: boolean[] };

const WORKERS = new Set(["orchestrator", "agent"]);
const base = (p: string) => p.replace(/\/+$/, "").split("/").pop() || p;

/** The block's one status (shared/blockStatus) as a map dot: accepted and exited read as done. */
export function agentState(b: StatusBlock, asks: boolean, reported = false): AgentState {
  const status = blockStatus(b, { asks, reported });
  return status === "accepted" || status === "exited" ? "done" : status;
}

/**
 * The effort a lane's command runs in: the one whose burst made the checkout for a command on that burst (merge-back,
 * abandon), else the effort on screen when it knows the checkout, else the first that does.
 */
export function laneEffort(lane: Lane, home: string, action: { maker?: boolean }): string {
  if (action.maker && lane.madeIn) return lane.madeIn;
  return lane.efforts.includes(home) ? home : (lane.efforts[0] ?? home);
}

/**
 * Several writers who share the checkout by area (`burst --owns`, `rex-effort writer`), none overlapping another:
 * that is the arrangement, not the two-writers trouble.
 */
export const sharedByArea = (c: Pick<Checkout, "writers" | "areas" | "overlap">): boolean =>
  c.writers > 1 && !c.overlap && Object.keys(c.areas ?? {}).length === c.writers;
/** A block's part in a checkout row: its writer, or one of the writers its areas name; else a helper. */
export const partIn = (c: Pick<Checkout, "writer" | "areas">, name: string): "writer" | "helper" =>
  c.writer === name || (!!c.areas && Object.hasOwn(c.areas, name)) ? "writer" : "helper";

/** The lanes of every source's checkouts: the same checkout in two efforts (the main checkout, often) is one lane. */
export function mapLanes(sources: MapSource[]): Lane[] {
  const lanes = new Map<string, Lane>();
  const writers = new Map<string, [number, number]>(); // lane → [other writers, orchestrators]
  for (const s of sources) {
    const host = s.host ?? "local";
    const blocks = new Map(s.blocks.filter((b) => WORKERS.has(b.role)).map((b) => [b.id, b]));
    const asks = new Set(s.asks);
    const reported = new Set(s.reported ?? []);
    const prs = new Map(s.prs.map((p) => [p.url, p]));
    for (const c of s.checkouts) {
      // Another effort's checkout (its records name it, or another Rex session's block works there) is that effort's
      // lane, from its own source when it is on screen; this effort neither shows nor acts on it (EFT-337). Unless this
      // effort's own agents work there (a `--dir` burst in it): they, their asks and their writes are on the lane, and
      // the row still claims no making, so the owner's source names who made it.
      if (c.elsewhere && !c.blocks.some((id) => blocks.has(id))) continue;
      const key = `${host}:${c.path}`;
      let lane = lanes.get(key);
      if (!lane) {
        lane = { key, host, checkout: { ...c, helpers: [...c.helpers], blocks: [...c.blocks] }, name: base(c.path), efforts: [], madeIn: c.made_by ? s.effort : null, parentKey: null,
          origin: "root", agents: [], pr: null, trouble: [], finished: false };
        lanes.set(key, lane);
      } else {
        // What one effort knows and another does not: a burst's record, the PR, the uncommitted count.
        const k = lane.checkout;
        if (k.made_by == null && c.made_by != null) lane.madeIn = s.effort;
        for (const f of ["branch", "head", "base", "base_commit", "parent", "made_by", "writer", "changes", "pr"] as const)
          if (k[f] == null && c[f] != null) (k as unknown as Record<string, unknown>)[f] = c[f];
        k.helpers = [...new Set([...k.helpers, ...c.helpers])];
        if (c.areas) k.areas = { ...k.areas, ...c.areas };
        k.blocks = [...new Set([...k.blocks, ...c.blocks])];
        k.orphan &&= c.orphan;
        k.missing ||= c.missing;
      }
      if (!lane.efforts.includes(s.effort) && (c.blocks.length || c.made_by || c.kind === "main")) lane.efforts.push(s.effort);
      // Every effort's orchestrator writes in its main checkout; only one of them counts, or the flag is always on.
      const orch = c.blocks.filter((id) => blocks.get(id)?.role === "orchestrator").length;
      const [w, o] = writers.get(key) ?? [0, 0];
      // Writers of separate areas in one effort count as one: together they write the checkout once.
      const own = sharedByArea(c) ? 1 : c.writers;
      writers.set(key, [w + Math.max(0, own - orch), o + orch]);
      for (const id of c.blocks) {
        const b = blocks.get(id);
        if (!b || lane.agents.some((a) => a.id === id)) continue;
        lane.agents.push({ id, name: b.name, effort: s.effort, host, state: agentState(b, asks.has(id), reported.has(id)), role: partIn(c, b.name) });
      }
      const pr = c.pr && (prs.get(c.pr.url) ?? null);
      if (c.pr && (!lane.pr || pr)) lane.pr = { n: c.pr.n, url: c.pr.url, state: c.pr.state, ci: pr?.ci ?? null, merge_ready: !!pr?.merge_ready };
    }
  }
  for (const lane of lanes.values()) {
    const c = lane.checkout;
    const [w, o] = writers.get(lane.key)!;
    c.writers = w + Math.min(o, 1);
    lane.trouble = [...(c.missing ? ["missing" as const] : []), ...(c.writers > 1 ? ["two-writers" as const] : []), ...(c.orphan ? ["orphan" as const] : [])];
    lane.finished = ended(lane);
  }
  // A fork under the checkout it came from; anything else under its repository's main checkout, off its base.
  for (const lane of lanes.values()) {
    const c = lane.checkout;
    if (c.kind === "main" || c.path === c.main) continue;
    const parent = c.parent ? lanes.get(`${lane.host}:${c.parent}`) : undefined;
    const main = lanes.get(`${lane.host}:${c.main}`);
    // Made from the main checkout (every plain `burst --repo`): off its base, not a fork of another checkout.
    if (parent && parent !== lane && parent.checkout.kind !== "main") [lane.parentKey, lane.origin] = [parent.key, "fork"];
    else if (main && main !== lane) [lane.parentKey, lane.origin] = [main.key, "base"];
  }
  // A cycle of parents (a record pointing back at its own fork): cut it at the lane met again.
  for (const lane of lanes.values()) {
    const seen = new Set<string>([lane.key]);
    for (let p = lane.parentKey; p; p = lanes.get(p)?.parentKey ?? null) {
      if (!seen.has(p)) {
        seen.add(p);
        continue;
      }
      const cut = lanes.get(p)!;
      [cut.parentKey, cut.origin] = [null, "root"];
      break;
    }
  }
  keepOpen(lanes);
  return [...lanes.values()];
}
/** Its PR is merged or closed and nobody works there any more. */
const ended = (lane: Lane) =>
  lane.checkout.kind !== "main" && !!lane.pr && (lane.pr.state === "merged" || lane.pr.state === "closed") &&
  !lane.agents.some((a) => a.state === "working" || a.state === "needs-you" || a.state === "unfinished") && !lane.checkout.missing;
/** A folded lane's children are not drawn: a lane is not finished while a lane below it is not. */
function keepOpen(lanes: ReadonlyMap<string, Lane>) {
  for (const lane of lanes.values())
    if (!lane.finished) for (let p = lanes.get(lane.parentKey!); p?.finished; p = lanes.get(p.parentKey!)) p.finished = false;
}

/** Within a parent: lanes with someone working or waiting first, then by name. */
const order = (a: Lane, b: Lane) =>
  Number(b.agents.some((x) => x.state !== "done" && x.state !== "idle")) - Number(a.agents.some((x) => x.state !== "done" && x.state !== "idle")) ||
  Number(!!b.agents.length) - Number(!!a.agents.length) ||
  a.name.localeCompare(b.name);

export interface RowOptions {
  /** Only lanes this effort knows, with the lanes above them so the tree keeps its shape. */
  effort?: string | null;
  /** Lane keys whose finished children are shown, not folded. */
  expanded?: ReadonlySet<string>;
}

/**
 * The map's rows, depth first: each lane under its parent, finished lanes folded into one row per parent; an expanded
 * parent shows them after its other lanes, its fold row (open) still last to fold them again. `rails[i]` says whether the line of depth i carries on below this row; `last` whether this row
 * is its parent's last.
 */
export function mapRows(lanes: Lane[], opts: RowOptions = {}): MapRow[] {
  let shown = lanes;
  if (opts.effort) {
    const byKey = new Map(lanes.map((l) => [l.key, l]));
    const keep = new Set<string>();
    for (const l of lanes)
      if (l.efforts.includes(opts.effort) || l.agents.some((a) => a.effort === opts.effort))
        for (let k: string | null = l.key; k && !keep.has(k); k = byKey.get(k)?.parentKey ?? null) keep.add(k);
    // Finished is judged again among the lanes shown: another effort's fork, not shown, holds no lane open here.
    shown = lanes.filter((l) => keep.has(l.key)).map((l) => ({ ...l, finished: ended(l) }));
    keepOpen(new Map(shown.map((l) => [l.key, l])));
  }
  const keys = new Set(shown.map((l) => l.key));
  const children = new Map<string | null, Lane[]>();
  for (const l of shown) {
    const p = l.parentKey && keys.has(l.parentKey) ? l.parentKey : null;
    children.set(p, [...(children.get(p) ?? []), l]);
  }
  const rows: MapRow[] = [];
  const walk = (parent: string | null, depth: number, rails: boolean[]) => {
    const all = (children.get(parent) ?? []).sort(order);
    const open = parent !== null && !!opts.expanded?.has(parent);
    const finished = parent === null ? 0 : all.filter((l) => l.finished).length;
    const active = open ? [...all.filter((l) => !l.finished), ...all.filter((l) => l.finished)] : all.filter((l) => parent === null || !l.finished);
    const folded = finished;
    const items: Array<Lane | number> = [...active, ...(folded ? [folded] : [])];
    items.forEach((item, i) => {
      const last = i === items.length - 1;
      if (typeof item === "number") {
        rows.push({ kind: "fold", key: `${parent}#fold`, parentKey: parent!, count: item, open, depth, last, rails });
        return;
      }
      rows.push({ kind: "lane", key: item.key, lane: item, depth, last, rails });
      walk(item.key, depth + 1, [...rails, !last]);
    });
  };
  walk(null, 0, []);
  return rows;
}

/** A lane's tip, in words: branch, uncommitted paths, PR and its checks. */
export function tipParts(lane: Lane): string[] {
  const c = lane.checkout;
  const branch = c.branch ?? (c.kind === "jj" ? "jj workspace" : c.kind === "folder" ? "folder" : "detached");
  const changes = c.missing ? null : c.changes == null ? "changes unknown" : c.changes ? `${c.changes} uncommitted` : "clean";
  const pr = lane.pr ? `#${lane.pr.n} ${lane.pr.state}${lane.pr.ci ? ` · checks ${lane.pr.ci}` : ""}${lane.pr.merge_ready ? " · ready" : ""}` : null;
  return [branch, changes, pr].filter((s): s is string => !!s);
}

/** Where a lane came from, in words: forked from its parent, made off a base, or the repository itself. */
export function originText(lane: Lane, lanes: ReadonlyMap<string, Lane>): string {
  const c = lane.checkout;
  if (lane.origin === "fork") return `forked from ${lanes.get(lane.parentKey!)?.name ?? c.parent}`;
  if (c.kind === "main") return "main checkout";
  if (c.base) return `off ${c.base}`;
  return c.kind === "jj" ? "jj workspace" : c.kind === "folder" ? "folder" : "worktree";
}

/** An agent's mark in text, so its state reads without colour: ● working, ▲ needs you, ! unfinished, ○ idle, ✓ done; helpers in ( ). */
export const AGENT_MARK: Record<AgentState, string> = { working: "●", "needs-you": "▲", unfinished: "!", idle: "○", done: "✓" };
export const AGENT_LABEL: Record<AgentState, string> = { working: "working", "needs-you": "needs you", unfinished: "unfinished", idle: "idle", done: "done" };
export const agentText = (a: MapAgent) => `${AGENT_MARK[a.state]} ${a.role === "helper" ? `(${a.name})` : a.name} ${AGENT_LABEL[a.state]}`;

/** The rows' tree prefix: "├─ ", "└─ " and "│  " as a terminal draws it. */
export function treePrefix(row: Pick<MapRow, "depth" | "last" | "rails">): string {
  if (!row.depth) return "";
  return row.rails.slice(1).map((on) => (on ? "│  " : "   ")).join("") + (row.last ? "└─ " : "├─ ");
}

/** The map as text lines, for `rex-effort board` and the terminal Board. */
export function mapLines(lanes: Lane[], opts: RowOptions = {}): string[] {
  const byKey = new Map(lanes.map((l) => [l.key, l]));
  return mapRows(lanes, opts).map((row) => {
    const prefix = treePrefix(row);
    if (row.kind === "fold") return `${prefix}… ${row.count} finished${row.open ? " (shown above)" : ""}`;
    const l = row.lane;
    const parts = [
      `${l.name}${l.host !== "local" ? `@${l.host}` : ""}`,
      originText(l, byKey),
      tipParts(l).join(", "),
      ...l.trouble.map((t) => TROUBLE_LABEL[t].toUpperCase()),
      ...l.agents.map(agentText),
    ];
    return prefix + parts.join("  ") + (l.finished ? "  (finished)" : "");
  });
}

/** A block's checkout for its chip: the checkout's folder name, its branch, and the block's part there. */
export function blockChip(
  block: Partial<Pick<Block, "checkout" | "checkout_role" | "branch">>,
  checkouts: Checkout[] | undefined,
): { name: string; path: string; branch: string | null; role: "writer" | "helper" | null } | null {
  if (!block.checkout) return null;
  const c = checkouts?.find((x) => x.path === block.checkout);
  return { name: base(block.checkout), path: block.checkout, branch: c?.branch ?? block.branch ?? null, role: block.checkout_role ?? null };
}
