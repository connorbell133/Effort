import { open, stat } from "node:fs/promises";
import { type ChatMessage, TRANSCRIPT_PAGE, type TranscriptQuery, type TranscriptSlice } from "../shared/effort.ts";

/** What readTranscript feeds: whole lines in, rows appended to out, the indexes of earlier rows it changed back. */
export type TranscriptParser = { out: ChatMessage[]; feed(text: string): number[] };

/** Feed whole JSONL lines without splitting a large transcript into an array. */
export function jsonlParser(
  out: ChatMessage[],
  skip: (line: string) => boolean,
  take: (record: Record<string, any>, line: number, changed: number[]) => void,
): TranscriptParser {
  let line = 0;
  return { out, feed };

  function feed(text: string) {
    const changed: number[] = [];
    for (let at = 0; at < text.length; line++) {
      const nl = text.indexOf("\n", at);
      const raw = text.slice(at, nl < 0 ? text.length : nl);
      at = nl < 0 ? text.length : nl + 1;
      if (!raw.trim() || skip(raw)) continue;
      try {
        take(JSON.parse(raw), line, changed);
      } catch {
        out.push({ id: `line-${line}`, role: "raw", text: raw, at: null });
      }
    }
    return changed;
  }
}

// --- an incremental reader per transcript: a byte offset into an append-only log, and what it parsed so far ---

interface Log {
  id: string;
  ino: number;
  offset: number; // bytes read: up to the end of the last whole line
  parser: TranscriptParser;
  rev: number; // one per read that found something
  born: number[]; // per message: the rev it was appended in
  revs: number[]; // per message: the rev it last changed in
}

let reads = 0;
const logs = new Map<string, Log>();
const reading = new Map<string, Promise<unknown>>(); // the last read of each file: they run one at a time

/**
 * Reads what was appended to `path` since the last read and parses only that. A file replaced under its path (another
 * inode) or cut shorter starts a new read from the top, under a new id. A missing file reads as empty.
 * key: another parser of the same file keeps its own Log under its own key (the Session tab's, session.ts).
 * Implementation note: one Log per transcript ever read, until quit, as the watchers are (bridge.ts).
 */
export function readTranscript(path: string, parser: () => TranscriptParser, key = path): Promise<Log> {
  const next = (reading.get(key) ?? Promise.resolve()).catch(() => {}).then(() => advance(path, parser, key));
  reading.set(key, next);
  return next;
}

async function advance(path: string, parser: () => TranscriptParser, key: string): Promise<Log> {
  const st = await stat(path).catch(() => null);
  let log = logs.get(key);
  if (!log || (st ? log.ino !== st.ino || st.size < log.offset : log.offset > 0)) {
    log = { id: `${++reads}`, ino: st?.ino ?? 0, offset: 0, parser: parser(), rev: 0, born: [], revs: [] };
    logs.set(key, log);
  }
  if (!st || st.size <= log.offset) return log;
  const f = await open(path, "r");
  try {
    const buf = Buffer.alloc(st.size - log.offset);
    const { bytesRead } = await f.read(buf, 0, buf.length, log.offset);
    const end = buf.subarray(0, bytesRead).lastIndexOf(10) + 1; // a line still being written waits for its newline
    if (!end) return log;
    log.offset += end;
    const rev = ++log.rev;
    const changed = log.parser.feed(buf.subarray(0, end).toString("utf8"));
    for (let i = log.born.length; i < log.parser.out.length; i++) log.born.push(rev), log.revs.push(rev);
    for (const i of changed) log.revs[i] = rev;
  } finally {
    await f.close();
  }
  return log;
}

/** Bounds for a tail or earlier page, shared by single logs and histories spanning multiple logs. */
export function pageRange(total: number, before?: number, limit = TRANSCRIPT_PAGE) {
  const end = Math.max(0, Math.min(before ?? total, total));
  return { start: Math.max(0, end - Math.max(1, Math.min(limit, 2000))), end };
}

/** What `q` asks of a read transcript (see TranscriptQuery). */
export function sliceOf(log: Pick<Log, "id" | "rev" | "born" | "revs" | "parser">, q: TranscriptQuery = {}): TranscriptSlice {
  const all = log.parser.out;
  const at = (start: number, end: number): TranscriptSlice => ({ log: log.id, rev: log.rev, total: all.length, start, messages: all.slice(start, end), changed: [] });
  if (q.log !== log.id || q.before !== undefined) {
    const { start, end } = pageRange(all.length, q.log === log.id ? q.before : undefined, q.limit);
    return at(start, end);
  }
  const since = q.rev ?? 0;
  let start = all.length;
  while (start > 0 && log.born[start - 1]! > since) start--;
  const out = at(start, all.length);
  for (let i = 0; i < start; i++) if (log.revs[i]! > since) out.changed.push([i, all[i]!]);
  return out;
}
