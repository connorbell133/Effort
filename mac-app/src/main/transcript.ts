import { createHash, type Hash } from "node:crypto";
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
  fileId: string;
  group: string;
  hash: Hash;
  digest: string;
  offset: number; // bytes read: up to the end of the last whole line
  parser: TranscriptParser;
  rev: number; // one per read that found something
  born: number[]; // per message: the rev it was appended in
  revs: number[]; // per message: the rev it last changed in
}

let reads = 0;
const chatLogs = new Map<string, Log>();
const sessionLogs = new Map<string, Log>();
const reading = new Map<string, Promise<Log>>();
const CACHE_ENTRIES = 8;
const CACHE_BYTES = 32 * 1024 * 1024;
const MAX_RECENT_ENTRIES = 32;
const MAX_RECENT_BYTES = 128 * 1024 * 1024;

function trim(logs: Map<string, Log>, group: string) {
  // Source bytes proxy for retained parser data. Give the most recent chat extra room across harness switches.
  let bytes = 0;
  for (const log of logs.values()) bytes += log.offset;
  for (const [key, log] of logs) {
    if (logs.size <= CACHE_ENTRIES && bytes <= CACHE_BYTES) break;
    if (reading.has(key)) continue;
    if (log.group === group && logs.size <= MAX_RECENT_ENTRIES && bytes <= MAX_RECENT_BYTES) continue;
    logs.delete(key);
    bytes -= log.offset;
  }
}

/**
 * Reads only complete appended lines. A replaced or shortened file starts from the top with a new id.
 * The Session tab has its own parser key and budget, so its refresh cannot evict the open chat.
 */
export function readTranscript(path: string, parser: () => TranscriptParser, key = path, group = key): Promise<Log> {
  const logs = key === path ? chatLogs : sessionLogs;
  const next = (reading.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const log = await advance(path, parser, logs.get(key), group);
    logs.delete(key);
    logs.set(key, log);
    return log;
  }).finally(() => {
    if (reading.get(key) === next) reading.delete(key);
    trim(logs, group);
  });
  reading.set(key, next);
  return next;
}

async function advance(path: string, parser: () => TranscriptParser, log: Log | undefined, group: string): Promise<Log> {
  const st = await stat(path).catch(() => null);
  const fileId = st ? [st.dev, st.ino].join(":") : "";
  if (!log || fileId !== log.fileId || (st && st.size < log.offset)) {
    const hash = createHash("sha256");
    log = { id: `${++reads}`, fileId, group, hash, digest: hash.copy().digest("hex"), offset: 0,
      parser: parser(), rev: 0, born: [], revs: [] };
  }
  log.group = group;
  if (!st || st.size <= log.offset) return log;
  const f = await open(path, "r");
  try {
    const buf = Buffer.alloc(st.size - log.offset);
    const { bytesRead } = await f.read(buf, 0, buf.length, log.offset);
    const end = buf.subarray(0, bytesRead).lastIndexOf(10) + 1; // a line still being written waits for its newline
    if (!end) return log;
    log.offset += end;
    const rev = ++log.rev;
    const complete = buf.subarray(0, end);
    log.hash.update(complete);
    log.digest = log.hash.copy().digest("hex");
    const changed = log.parser.feed(complete.toString("utf8"));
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
