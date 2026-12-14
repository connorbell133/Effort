import type { ArchivedRow, BoardRevision, WireObject } from "./protocol.js";

export interface ProjectionBlock {
  id: string;
  name: string;
  folder: string;
  role: string;
  state: string;
  since: string | null;
  tickets: string[];
  task: string;
  prs: { repo: string; n: number }[];
  holds: string[];
  ports: number[];
  shared: string[];
  question: string;
  done: string;
  unfinished: string;
  now: string;
  verdict: { verdict: "accepted" | "rejected"; text: string; stale_at?: string | null } | null;
  decision: "" | "ACC" | "REJ";
  placed: boolean;
}

export interface ProjectionTicket {
  id: string;
  title: string;
  state: string;
  parent: string | null;
  prs: string[];
  burst: string | null;
}

export type CheckoutTreeRow = { key: string; depth: number; rails: boolean[]; last: boolean } & (
  | { kind: "fold"; parentKey: string; count: number }
  | {
    kind: "checkout";
    name: string; path: string; host: string; checkoutKind: "main" | "worktree" | "jj" | "folder";
    origin: "fork" | "base" | "root"; parent: string | null; base: string | null;
    branch: string | null; missing: boolean; changes: number | null;
    pr: { n: number; state: string; ci: string | null; merge_ready: boolean } | null;
    trouble: ("missing" | "two-writers" | "orphan")[];
    agents: { id: string; name: string; role: "writer" | "helper"; state: "working" | "needs-you" | "unfinished" | "idle" | "done" }[];
    finished: boolean;
  }
);

export interface BoardDetails {
  revision: BoardRevision;
  session: string;
  sessionId: string;
  engine: "serve" | "board" | null;
  blocks: ProjectionBlock[];
  agents: string[];
  asks: string[];
  done: string[];
  merge: { url: string; tickets: string[] }[];
  progress: { id: string; title: string; children: { id: string; stage: string; title: string }[] }[];
  tickets: ProjectionTicket[];
  checkouts: WireObject[];
  checkoutTree: CheckoutTreeRow[];
  prsStale: string | null;
}

export interface PortfolioPrograms {
  session: string;
  counts: Record<string, number>;
}

export interface ArchivedInventory {
  observedAt: string;
  session: string | null;
  rows: ArchivedRow[];
}
