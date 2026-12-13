import type { ArchivedBlock, Block, InboxItem } from "../../../../../engine/node/src/shared/effort";
import { settledStatus, statusIn, type StatusBlock } from "../../../../../engine/node/src/shared/blockStatus.ts";

/** A burst is a block `rex-effort burst` started: it has a profile. */
export const isBurst = (b: Pick<Block, "profile">) => b.profile !== null;

/** Blocks with a chat: agents and the orchestrator. Every other role opens the terminal view. */
export const hasChat = (b: Block) => b.role === "agent" || b.role === "orchestrator";

// A pane beside the orchestrator can inherit its window label.
export const blockTitle = (b: Block, orchestrator: Block | undefined) =>
  !hasChat(b) && b.name === orchestrator?.name ? `${b.name} · ${b.role}` : b.name;

export const isAgent = (b: Pick<Block, "role">) => b.role === "agent";

/** A burst with nothing left running or to do (shared/blockStatus): accepted, exited, or done with no open PR. */
export const finished = (b: StatusBlock & Pick<Block, "prs">, inbox?: readonly InboxItem[] | null) =>
  settledStatus(statusIn(b, inbox), b);

/** The PR a block row shows: its open one. A merged or closed PR is history, in Work, not the row's PR. */
export const rowPr = <P extends { state: string }>(b: { prs?: readonly P[] }): P | undefined => b.prs?.find((p) => p.state === "open");

/** Only parents in this list count. Members of a parent cycle become roots, keeping their own children. */
export function blockHierarchy(blocks: readonly Block[]) {
  const ids = new Set(blocks.map(b => b.id));
  const parentOf = new Map(blocks.map(b => [b.id, b.parent && ids.has(b.parent) ? b.parent : null]));
  const resolved = new Set<string>();
  for (const b of blocks) {
    const path = new Set<string>();
    let id: string | null = b.id;
    while (id !== null && !resolved.has(id) && !path.has(id)) {
      path.add(id);
      id = parentOf.get(id) ?? null;
    }
    while (id !== null && path.has(id)) {
      const parent: string | null = parentOf.get(id) ?? null;
      parentOf.set(id, null);
      id = parent;
    }
    for (const member of path) resolved.add(member);
  }
  const children = new Map<string | null, Block[]>();
  for (const b of blocks) {
    const parent = parentOf.get(b.id) ?? null;
    const siblings = children.get(parent);
    if (siblings) siblings.push(b);
    else children.set(parent, [b]);
  }
  return { parentOf, childrenOf: (parent: string | null): readonly Block[] => children.get(parent) ?? [] };
}

export function burstTree(blocks: readonly Block[]) {
  const { childrenOf } = blockHierarchy(blocks.filter(isAgent));
  const rows: Array<{ block: Block; depth: number }> = [];
  function walk(parent: string | null, depth: number) {
    for (const block of childrenOf(parent)) {
      rows.push({ block, depth });
      walk(block.id, depth + 1);
    }
  }
  walk(null, 0);
  return rows;
}

/** An archived block in the shape the chat views read: state "closed", nothing live. */
export const archivedAsBlock = (a: ArchivedBlock): Block => ({
  id: a.id,
  name: a.name,
  role: a.role,
  state: "closed",
  folder: null,
  placed: false,
  host: "local",
  cwd: a.cwd,
  ports: [],
  holds: [],
  now: "",
  task: a.task,
  ticket: null,
  prs: a.prs.map((p) => ({ ...p, title: "", ci: null, review: null, merge_ready: false, tickets: [], block: a.id, via: "burst" as const })),
  parent: null,
  profile: a.profile,
  until: null,
  checks: [],
  unfinished: null,
  transcript: a.transcript,
  brief: null,
  report: a.report,
  branch: a.branch,
  harness: a.kind ?? null,
  since: a.closed_at,
});
