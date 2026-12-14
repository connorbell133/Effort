import type { BlockLive, TranscriptQuery, TranscriptSlice } from "./effort.ts";

type Effort = { effort: string };
type Block = Effort & { block: string };
type Mutation = Effort & { requestId: string };
type ReopenTarget = { block: string; target?: never } | { target: string; block?: never };
type Receipt<T> =
  | { status: "done"; value: T }
  | { status: "in_progress" | "uncertain"; message: string };

export interface TerminalOperations {
  "terminal.capture": [Block & { lines: number }, { block: string; text: string }];
  "terminal.history": [Block & { query?: TranscriptQuery }, TranscriptSlice];
  "terminal.resolve": [Effort & { target: string }, { block: string; name: string }];
  "terminal.live": [{ block: string }, BlockLive];
  "terminal.key": [Block & Mutation & { keys: string[] }, Receipt<{ block: string; name: string; keys: string[] }>];
  "terminal.place": [Mutation, Receipt<{ moved: string[] }>];
  "terminal.detach": [Mutation, Receipt<{ moved: string[] }>];
  "terminal.answer": [Block & Mutation & { kind: "codex-hooks"; label: string }, Receipt<{ applied: boolean }>];
  "terminal.approve": [Block & Mutation & { approvalId: number | string; decision: string }, Receipt<{ applied: boolean }>];
  "terminal.reopen": [Mutation & ReopenTarget, Receipt<{ effort: string; block: string; session: string; agent: string; reopened: boolean }>];
  "port.lease": [Block & Mutation, Receipt<{ block: string; name: string; port: number }>];
  "service.start": [Mutation & { name: string; words: string[]; cwd: string; callerBlock?: string },
    Receipt<{ block: string; name: string; port: number; label: string; cwd: string }>];
}

const text = (value: unknown, max = 8192): value is string =>
  typeof value === "string" && value.length <= max && !value.includes("\0");
const effort = (value: unknown) => text(value) && /^[^/\\-][^/\\]*$/.test(value);
const block = (value: unknown) => typeof value === "string" && /^block:[\w-]{1,64}$/.test(value);
const requestId = (value: unknown) => typeof value === "string" && /^[a-z0-9_-]{1,128}$/i.test(value);
const integer = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const optional = (check: (value: unknown) => boolean) => (value: unknown) => value === undefined || check(value);
const words = (maxItems: number, maxWord: number) => (value: unknown) =>
  Array.isArray(value) && value.length > 0 && value.length <= maxItems && value.every(word => text(word, maxWord) && word.length > 0);
function object(value: unknown, fields: Record<string, (value: unknown) => boolean>) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return Object.keys(entry).every(key => Object.hasOwn(fields, key)) &&
    Object.entries(fields).every(([key, check]) => check(Object.hasOwn(entry, key) ? entry[key] : undefined));
}
const index = optional(value => integer(value, 0));
const cursorText = (value: unknown) => text(value, 2048);
const query = (value: unknown) => object(value, {
  log: optional(cursorText), rev: index, before: index, start: index,
  continuity: optional(value => object(value, {
    history: cursorText, offset: value => integer(value, 0), digest: cursorText,
  })),
  limit: optional(value => integer(value, 1, 100)),
});
const targeted = { effort, block };
const mutation = { effort, requestId };
export const terminalValidators = {
  "terminal.capture": { ...targeted, lines: value => integer(value, 1, 10_000) },
  "terminal.history": { ...targeted, query: optional(query) },
  "terminal.resolve": { effort, target: value => text(value) && !!value.trim() },
  "terminal.live": { block },
  "terminal.key": { ...mutation, block, keys: words(32, 128) },
  "terminal.answer": { ...mutation, block, kind: value => value === "codex-hooks", label: value => text(value, 256) && !!value.trim() },
  "terminal.approve": { ...mutation, block, approvalId: value => text(value, 256) && !!value.trim() || integer(value, Number.MIN_SAFE_INTEGER),
    decision: value => text(value, 128) && !!value.trim() },
  "terminal.place": mutation,
  "terminal.detach": mutation,
  "terminal.reopen": { ...mutation, block: optional(block), target: optional(value => text(value) && !!value.trim()) },
  "port.lease": { ...mutation, block },
  "service.start": {
    ...mutation,
    name: value => text(value, 128) && !!value.trim() && !value.includes("/"),
    words: words(256, 8192),
    cwd: value => text(value) && value.startsWith("/"),
    callerBlock: optional(block),
  },
} satisfies { [O in keyof TerminalOperations]: { [P in keyof TerminalOperations[O][0]]-?: (value: unknown) => boolean } };
