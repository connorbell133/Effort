// The checkout map's layout on the dashboard: which efforts it reads, each row's tree lines, and how an agent's dot
// looks. The lanes and rows themselves come from shared/checkoutMap.ts, the same model `rex-effort board` prints.
// Pure, so it is tested without a DOM.
import type { EffortHome, EffortSummary } from "../../../../../../engine/node/src/shared/effort";
import type { AgentState, MapAgent, MapRow, MapSource } from "../../../../../../engine/node/src/shared/checkoutMap";
import { inboxFlags } from "../../../../../../engine/node/src/shared/blockStatus.ts";

/** One effort's board as a map source: its checkouts, blocks, PRs (for checks), and the blocks Needs you names or that reported done. */
export function homeSource(home: EffortHome): MapSource {
  return {
    effort: home.name,
    host: home.host,
    checkouts: home.checkouts ?? [],
    blocks: home.blocks,
    prs: home.prs,
    asks: blocksWith(home, "asks"),
    reported: blocksWith(home, "reported"),
  };
}

/** The blocks the inbox names that need you (an actionable ask or merge decision), or that reported done. */
const blocksWith = (home: EffortHome, flag: "asks" | "reported") =>
  [...new Set(home.inbox.flatMap((i) => (i.block ? [i.block] : [])))].filter((id) => inboxFlags(home.inbox, id)[flag]);

/**
 * The efforts the map reads: every live effort of this one's project on the same host (the whole project), else this
 * effort alone. Its own name comes first.
 */
export function mapEfforts(effort: string, host: string, efforts: readonly EffortSummary[] | null): string[] {
  const me = efforts?.find((e) => e.name === effort && e.host === host);
  if (!me?.projectKey) return [effort];
  const others = efforts!.filter((e) => e.projectKey === me.projectKey && e.host === host && e.live && !e.archived && e.name !== effort);
  return [effort, ...others.map((e) => e.name)];
}

/** Columns of the tree gutter, in units of one indent. */
export interface Gutter {
  width: number; // columns: depth + 1
  rails: number[]; // columns with a line from top to bottom (a lane further up still has lanes below)
  elbow: { column: number; through: boolean; dashed: boolean } | null; // the line from the parent's column to this node
  node: number; // the column of this lane's node
  down: boolean; // the node has lanes under it: a line from it to the bottom
}

/** The gutter of each row: `treePrefix` (shared) as lines. A lane off its base hangs on a dashed line, a fork on a solid one. */
export function gutters(rows: MapRow[]): Gutter[] {
  return rows.map((row, i) => {
    const next = rows[i + 1];
    const rails: number[] = [];
    for (let j = 1; j < row.depth; j++) if (row.rails[j]) rails.push(j - 1);
    return {
      width: row.depth + 1,
      rails,
      elbow: row.depth ? { column: row.depth - 1, through: !row.last, dashed: row.kind === "lane" && row.lane.origin === "base" } : null,
      node: row.depth,
      down: row.kind === "lane" && !!next && next.depth > row.depth,
    };
  });
}

export type DotShape = "circle" | "ring" | "triangle" | "check";

/** An agent's dot: its shape and words carry the state without colour; working pulses (unless motion is reduced). */
export function dot(agent: Pick<MapAgent, "state" | "role">): { shape: DotShape; tone: string; pulse: boolean; outlined: boolean; label: string } {
  const look: Record<AgentState, { shape: DotShape; tone: string; label: string }> = {
    working: { shape: "circle", tone: "text-info", label: "working" },
    "needs-you": { shape: "triangle", tone: "text-warning", label: "needs you" },
    idle: { shape: "ring", tone: "text-muted-foreground", label: "idle" },
    unfinished: { shape: "triangle", tone: "text-warning", label: "unfinished" },
    done: { shape: "check", tone: "text-success", label: "done" },
  };
  const l = look[agent.state];
  return { ...l, pulse: agent.state === "working", outlined: agent.role === "helper", label: agent.role === "helper" ? `${l.label}, helper` : `${l.label}, writer` };
}
