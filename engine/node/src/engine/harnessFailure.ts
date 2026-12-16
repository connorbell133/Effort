// Whether a burst's harness stopped on an error, from the harness's own record of the conversation (EFT-324). A
// harness that fails a turn (a model it does not run, a lost sign-in) goes idle at its prompt like one that finished,
// and its terminal is the only place that said why: Effort took it for idle work and nudged it (LEFT). The record says
// it plainly: a Codex rollout's `error` event or failed `task_complete`, a Claude Code transcript's API error message.
// A later turn that starts clears it. Only the end of the file is read, and a file is read again only when it changed.
import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, statSync } from "node:fs";

type Json = Record<string, any>;
const TAIL = 256 * 1024;
const cache = new Map<string, { size: number; mtimeMs: number; error: Failure | null }>();

const text = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((b: Json) => (typeof b?.text === "string" ? b.text : "")).join(" ")
      : "";

/** A failure: its text, and which occurrence it is (the error line's time, or a hash of the line), so an answered one
 * does not hide the next failure with the same text. */
export interface Failure {
  text: string;
  occurrence: string;
}

/** The error a turn ended on, folded over a record's lines in order: null once a later turn starts or the agent speaks. */
export function lastTurnError(kind: string, lines: string[]): Failure | null {
  let error: string | null = null,
    occurrence = "";
  for (const line of lines) {
    const before: string | null = error;
    let d: Json;
    try {
      d = JSON.parse(line);
    } catch {
      continue; // the torn first line of a tail, or one being written
    }
    if (kind === "codex") {
      const p: Json = d.payload ?? {};
      if (d.type !== "event_msg") continue;
      if (p.type === "task_started" || p.type === "agent_message") error = null;
      // stream_error is Codex retrying: the turn goes on.
      else if (p.type === "error") error = String(p.message ?? "Codex reported an error");
      else if (p.type === "task_complete" && p.error) error = String(p.error.message ?? JSON.stringify(p.error));
    } else if (kind === "claude") {
      if (d.isSidechain) continue;
      if (d.type === "assistant" && d.isApiErrorMessage) error = text(d.message?.content).trim() || "Claude Code reported an API error";
      else if (d.type === "assistant" || (d.type === "user" && typeof d.message?.content === "string")) error = null;
    }
    if (error !== null && error !== before)
      occurrence = typeof d.timestamp === "string" ? d.timestamp : createHash("sha256").update(line).digest("hex").slice(0, 16);
  }
  return error === null ? null : { text: error.replace(/\s+/g, " ").slice(0, 300), occurrence };
}

/** lastTurnError of the record at `path`, or null when there is none to read. Sync: Board refreshes patch blocks in place. */
export function recordedFailure(kind: string | undefined, path: string | null | undefined): Failure | null {
  if (!path || (kind !== "codex" && kind !== "claude")) return null;
  let info: ReturnType<typeof statSync>;
  try {
    info = statSync(path, { throwIfNoEntry: false });
  } catch {
    return null; // a folder on its path can't be searched: this record is unreadable, other blocks go on
  }
  if (!info) return null;
  const hit = cache.get(path);
  if (hit && hit.size === info.size && hit.mtimeMs === info.mtimeMs) return hit.error;
  let error: Failure | null = null;
  try {
    const fd = openSync(path, "r");
    try {
      const length = Math.min(info.size, TAIL);
      const buf = Buffer.alloc(length);
      readSync(fd, buf, 0, length, info.size - length);
      error = lastTurnError(kind, buf.toString("utf8").split("\n").filter(Boolean));
    } finally {
      closeSync(fd);
    }
  } catch {
    return null; // unreadable now: the next refresh
  }
  if (cache.size > 500) cache.clear();
  cache.set(path, { size: info.size, mtimeMs: info.mtimeMs, error });
  return error;
}
