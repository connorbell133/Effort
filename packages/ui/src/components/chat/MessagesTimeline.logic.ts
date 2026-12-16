// Ported from t3code apps/web/src/components/chat/MessagesTimeline.logic.ts: rows come from transcript
// ChatMessages instead of projected turn items; runs, approvals, plans, folds and attempts are dropped.
import type { ChatMessage } from "../../shared/effort";

export type TimelineRow =
  | { kind: "message"; id: string; message: ChatMessage; groupedWithPrevious: boolean; groupedWithNext: boolean }
  | { kind: "work"; id: string; entries: ChatMessage[]; createdAt: string | null; collapsible: boolean }
  | { kind: "system"; id: string; message: ChatMessage }
  | { kind: "raw"; id: string; message: ChatMessage }
  | { kind: "thinking"; id: string; message: ChatMessage }
  | { kind: "output"; id: string; message: ChatMessage }
  | { kind: "actions"; id: string; message: ChatMessage }
  /** A user turn Effort or another block typed (its message.sender): never the person's bubble. */
  | { kind: "sent"; id: string; message: ChatMessage };

/**
 * Consecutive tool calls form one work group, as t3code groups a run's tool activity. Every group but the
 * last (the one still running) folds behind its summary once it has more than one entry.
 */
export function deriveTimelineRows(messages: ReadonlyArray<ChatMessage>): TimelineRow[] {
  const rows: TimelineRow[] = [];
  for (const message of messages) {
    const last = rows.at(-1);
    if (message.tool?.actions?.length) {
      rows.push({ kind: "actions", id: message.id, message }); // its cards, never folded into a work group
    } else if (message.role === "tool") {
      if (last?.kind === "work") last.entries.push(message);
      else rows.push({ kind: "work", id: `work:${message.id}`, entries: [message], createdAt: message.at, collapsible: false });
    } else if (message.role === "user" && message.sender) {
      rows.push({ kind: "sent", id: message.id, message });
    } else if (message.role === "user" || message.role === "assistant") {
      const grouped = last?.kind === "message" && last.message.role === message.role;
      if (grouped) last.groupedWithNext = true;
      rows.push({ kind: "message", id: message.id, message, groupedWithPrevious: grouped, groupedWithNext: false });
    } else {
      rows.push({ kind: message.role, id: message.id, message });
    }
  }
  const lastWork = rows.findLastIndex((row) => row.kind === "work");
  rows.forEach((row, index) => {
    if (row.kind === "work") row.collapsible = row.entries.length > 1 && index !== lastWork;
  });
  return rows;
}

/**
 * The rows of `next` that equal one in `prev` (same id, same messages by identity, same flags) as prev's object, so a
 * memoized row view skips them: a slice that adds one message re-renders one or two rows, not every one.
 */
export function reuseRows(prev: ReadonlyArray<TimelineRow>, next: TimelineRow[]): TimelineRow[] {
  if (!prev.length) return next;
  const byId = new Map(prev.map((r) => [r.id, r]));
  return next.map((row) => {
    const old = byId.get(row.id);
    return old && sameRow(old, row) ? old : row;
  });
}

function sameRow(a: TimelineRow, b: TimelineRow): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "work" && b.kind === "work")
    return a.collapsible === b.collapsible && a.createdAt === b.createdAt && a.entries.length === b.entries.length && a.entries.every((e, i) => e === b.entries[i]);
  if (a.kind === "message" && b.kind === "message")
    return a.message === b.message && a.groupedWithPrevious === b.groupedWithPrevious && a.groupedWithNext === b.groupedWithNext;
  return "message" in a && "message" in b && a.message === b.message;
}

type ToolKind = "command" | "read" | "edit" | "search" | "web" | "agent" | "skill" | "todo" | "tool";

export function toolKind(name: string): ToolKind {
  if (/^(bash|shell|exec|command)/i.test(name)) return "command";
  if (/^(read|view|notebookread)/i.test(name)) return "read";
  if (/^(edit|multiedit|write|notebookedit|apply_patch)/i.test(name)) return "edit";
  if (/^(grep|glob|search|ls)/i.test(name)) return "search";
  if (/^web/i.test(name)) return "web";
  if (/^(task|agent)/i.test(name)) return "agent";
  if (/^skill/i.test(name)) return "skill";
  if (/^todo/i.test(name)) return "todo";
  return "tool";
}

const SUMMARY: Record<ToolKind, (n: number) => string> = {
  command: (n) => (n === 1 ? "ran a command" : `ran ${n} commands`),
  read: (n) => (n === 1 ? "read a file" : `read ${n} files`),
  edit: (n) => (n === 1 ? "edited a file" : `edited ${n} files`),
  search: (n) => (n === 1 ? "searched once" : `searched ${n} times`),
  web: (n) => (n === 1 ? "fetched a page" : `fetched ${n} pages`),
  agent: (n) => (n === 1 ? "started an agent" : `started ${n} agents`),
  skill: (n) => (n === 1 ? "used a skill" : `used ${n} skills`),
  todo: (n) => (n === 1 ? "updated the todo list" : `updated the todo list ${n} times`),
  tool: (n) => (n === 1 ? "used a tool" : `used ${n} tools`),
};

/** "Ran 2 commands, read 3 files": a folded work group's label. */
export function workGroupSummary(entries: ReadonlyArray<ChatMessage>): string {
  const counts = new Map<ToolKind, number>();
  for (const entry of entries) {
    const kind = toolKind(entry.tool?.name ?? "");
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const text = [...counts].map(([kind, n]) => SUMMARY[kind](n)).join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const SUMMARY_KEYS = ["command", "file_path", "path", "pattern", "query", "url", "skill", "description", "prompt"];

/** A tool call's one-line summary: the transcript stores input as JSON, so show its telling field, not the braces. */
export function toolInputSummary(input: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return input;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return input;
  const o = parsed as Record<string, unknown>;
  const key = SUMMARY_KEYS.find((k) => typeof o[k] === "string") ?? Object.keys(o).find((k) => typeof o[k] === "string");
  return key ? (o[key] as string).replace(/\s+/g, " ").trim() : input;
}

/** A tool row's image label: the file a Read named, else "image" (an MCP screenshot), and the size. */
export function imageLabel(input: string, bytes: number): string {
  let name = "image";
  try {
    const o = JSON.parse(input) as Record<string, unknown>;
    const path = [o.file_path, o.path, o.filename].find((v) => typeof v === "string") as string | undefined;
    if (path) name = path.split("/").pop() || name;
  } catch {
    // not JSON: no name
  }
  const size = bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${name} · ${size}`;
}

/** How long something has run, for a ticking label: "8s", "1m 05s", "2h 03m". "" for a time that is not one. */
export function elapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const two = (n: number) => String(n).padStart(2, "0");
  if (s < 3600) return `${Math.floor(s / 60)}m ${two(s % 60)}s`;
  return `${Math.floor(s / 3600)}h ${two(Math.floor((s % 3600) / 60))}m`;
}

/** A block's "now" line without the harness's own timer and key hint ("… (8m 27s • esc to interrupt)"): the line has its own. */
export const withoutHint = (now: string): string => now.replace(/\s*\([^()]*esc to interrupt[^()]*\)\s*$/i, "").trim();

/**
 * What the top of a fully loaded conversation says: where it starts, or that what came before it is not available (its
 * first message is not one of the human's, as when a transcript was resumed or compacted). null while earlier messages
 * can still load, or with nothing to show.
 */
export function historyMarker(earlier: number, messages: ReadonlyArray<ChatMessage> | null): string | null {
  if (earlier > 0 || !messages?.length) return null;
  const first = messages.find((m) => m.role === "user" || m.role === "assistant");
  return first?.role === "user" ? "Start of the conversation" : "Earlier history isn’t available";
}
