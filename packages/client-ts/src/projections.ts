import type { ArchivedRow, BoardRevision, WireObject, WorkSource } from "./protocol.js";

export interface ProjectionBlock {
  id: string;
  name: string;
  folder: string;
  role: string;
  state: string; // Rex's raw state: "" for a plain command
  /** The block's one status, as every view shows it (shared/blockStatus.ts). Absent from an older engine. */
  status?: "needs-you" | "working" | "accepted" | "unfinished" | "done" | "exited" | "idle";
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
  app: string | null;
  cwd: string;
  signalAt: string | null;
  questionKey?: string;
}

export interface ProjectionTicket {
  id: string;
  title: string;
  state: string;
  parent: string | null;
  prs: string[];
  burst: string | null;
}

export interface ProjectionPr {
  repo: string;
  n: number;
  url: string;
  title: string;
  tickets: string[];
  state: string;
  ci: string;
  review: string;
  cell: string;
  recent: boolean;
  block: string | null;
  branch: string;
  head: string;
  worktree: string | null;
  proof: { url: string; sha: string } | null;
  changed: string[];
  linear: string[];
}

export interface BoardPrDetails {
  checks: { bucket: string; name: string }[];
  briefs: string[];
  designFiles: string[];
}

export type CheckoutTreeRow = { key: string; depth: number; rails: boolean[]; last: boolean } & (
  | { kind: "fold"; parentKey: string; count: number; open: boolean }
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

export type ProjectionCheckoutAction = {
  id: "fork" | "catch-up" | "merge-back" | "abandon";
  label: string;
  description: string;
  needsName?: boolean;
  confirm?: boolean;
};

export interface BoardDetails {
  revision: BoardRevision;
  session: string;
  sessionId: string;
  engine: "serve" | "board" | null;
  blocks: ProjectionBlock[];
  agents: string[];
  asks: string[];
  done: string[];
  prs: ProjectionPr[];
  merge: { url: string; tickets: string[] }[];
  progress: { id: string; title: string; children: { id: string; stage: string; title: string; pr: string | null }[] }[];
  tickets: ProjectionTicket[];
  checkouts: WireObject[];
  checkoutTree: CheckoutTreeRow[];
  checkoutActions: Record<string, ProjectionCheckoutAction[]>;
  prsStale: string | null;
  theme: string;
  workSources?: { github: WorkSource; linear: WorkSource };
  recorder: { request: string; auto: boolean; setup: string; repos: string[]; idle: string[] } | null;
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

/** The independent observer socket has a fixed, read-only operation set and legacy JSONL framing. */
export type ObserverSession = { session_id: string; label: string };
export type ObserverBlock = {
  id: string;
  name: string;
  folder: string;
  placed: boolean;
  state: string;
  cwd: string;
  ports: number[];
};
export type ObserverPing = { engine: "typescript-read"; pid: number };
export type ObserverOperation = "ping" | "sessions" | "blocks" | "screen";
export type ObserverRequest = { id: number } & (
  | { op: "ping" | "sessions" }
  | { op: "blocks"; session: string }
  | { op: "screen"; block: string }
);
export type ObserverResult = ObserverPing | ObserverSession[] | ObserverBlock[] | string;
export type ObserverPush = { engine: "typescript-read"; link: "up" | "down" }
  | { event: { event: string; session?: string; block?: string } };
export type ObserverMessage = ObserverPush | { id: number; result: ObserverResult } | { id?: number; error: string };
