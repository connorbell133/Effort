import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { blockChain } from "../shared/blockChain.ts";
import { parseJsonFile } from "../shared/damagedFile.ts";
import { harnessName, type ChatMessage, type TranscriptQuery, type TranscriptSlice } from "../shared/effort.ts";
import { harnessFor } from "./harness/index.ts";
import { assignSenders, readSent } from "./sentLedger.ts";
import { pageRange, readTranscript, sliceOf } from "./transcript.ts";

type Json = Record<string, any>;

/**
 * A block's transcript as the SessionStart hook recorded it in an effort's state (`STATE_DIR/<effort>/state.json`):
 * a live block's `transcripts`, else a closed one's `archived`. null when no effort has it.
 */
export const recordedTranscript = async (stateDir: string, blockId: string) => (await recordedLog(stateDir, blockId))?.path ?? null;

type SessionFile = { path: string | null; kind: string; session: string | null; switchAt: string | null; switchModel: string | null; block: string };

const readHistory = (stateDir: string, blockId: string, effortState?: string) => {
  const read = (st: Json, dir: string) => {
    const sessions: SessionFile[] = [];
    const chain = blockChain(st, blockId);
    for (const block of chain) {
      const entry = st.transcripts?.[block] ?? st.archived?.[block];
      if (!entry) continue;
      for (const r of [...(Array.isArray(entry.previous) ? entry.previous : []), entry]) {
        const path = r?.transcript_path ?? r?.transcript;
        sessions.push({ block, path: typeof path === "string" && path ? path : null,
          kind: typeof r?.kind === "string" ? r.kind : "claude", session: typeof r?.session_id === "string" ? r.session_id : null,
          switchAt: typeof r?.switch_at === "string" ? r.switch_at : null,
          switchModel: typeof r?.switch_model === "string" ? r.switch_model : null });
      }
    }
    return sessions.length ? { sessions, dir, chain, current: chain.at(-1)! } : null;
  };
  if (effortState) return readFile(effortState, "utf8").then(data => read(parseJsonFile(effortState, data), dirname(effortState)), error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  return recorded(stateDir, read);
};

const pendingHistory = new Map<string, ReturnType<typeof readHistory>>();

/** Session files oldest first, following a migrated Rex block back to its predecessor. */
export function recordedHistory(stateDir: string, blockId: string, effortState?: string) {
  const key = JSON.stringify([stateDir, blockId, effortState]);
  const pending = pendingHistory.get(key);
  if (pending) return pending;
  // Chat, live state and the model picker can ask together. Later requests still read current state.
  const read = readHistory(stateDir, blockId, effortState).finally(() => pendingHistory.delete(key));
  pendingHistory.set(key, read);
  return read;
}

/** The current file alone is used for sending, model selection and live approvals. */
export async function recordedLog(stateDir: string, blockId: string) {
  const history = await recordedHistory(stateDir, blockId);
  const last = history?.sessions.at(-1);
  return last?.path && last.block === history?.current ? { path: last.path, kind: last.kind, session: last.session } : null;
}

/** The latest block's saved scrollback, once closed. */
export const recordedScreen = (stateDir: string, blockId: string) =>
  recorded(stateDir, (st) => {
    const id = blockChain(st, blockId).at(-1)!;
    return typeof st.archived?.[id]?.screen === "string" ? st.archived[id].screen as string : null;
  });

export const screenTextTail = (text: string) => text.split("\n").slice(-400).join("\n");

export async function archivedScreen(stateDir: string, blockId: string): Promise<string | null> {
  const path = await recordedScreen(stateDir, blockId);
  return path === null ? null : screenTextTail(await readFile(path, "utf8"));
}

async function recorded<T>(stateDir: string, pick: (st: Json, dir: string) => T): Promise<NonNullable<T> | null> {
  for (const name of await readdir(stateDir).catch(() => [] as string[])) {
    const dir = join(stateDir, name);
    try {
      const found = pick(JSON.parse(await readFile(join(dir, "state.json"), "utf8")), dir);
      if (found) return found;
    } catch {
      // no state, or being written: the next effort
    }
  }
  return null;
}

/** Switches come from the effort's bounded action log. A rotated-out action still has its boundary in the session record. */
async function switchLabels(dir: string) {
  const labels = new Map<string, string>();
  const files = await Promise.all(["actions.1.jsonl", "actions.jsonl"].map(name => readFile(join(dir, name), "utf8").catch(() => "")));
  for (const file of files) for (const line of file.split("\n")) {
    if (!line.includes('"switch"')) continue;
    try {
      const a = JSON.parse(line);
      if (a?.action === "switch" && typeof a.to === "string")
        labels.set(`${a.block}/${a.at}`, [harnessName(a.to), a.model].filter(Boolean).join(" · "));
    } catch { /* incomplete log line */ }
  }
  return labels;
}

async function matchesPrefix(path: string, offset: number, digest: string) {
  const hash = createHash("sha256");
  if (offset) {
    try {
      for await (const chunk of createReadStream(path, { end: offset - 1 })) hash.update(chunk);
    } catch {
      return false;
    }
  }
  return hash.digest("hex") === digest;
}

/** A tail, earlier page, delta, or (null) full timeline. Only the requested rows are copied across the bridge. */
export async function chatSlice(stateDir: string, blockId: string, query: TranscriptQuery | null,
  watch?: (blockId: string, path: string) => void, effortState?: string): Promise<TranscriptSlice> {
  const history = await recordedHistory(stateDir, blockId, effortState);
  const sessions = history?.sessions ?? [];
  const group = JSON.stringify([stateDir, history?.current ?? blockId]);
  const loaded = await Promise.all(sessions.map(async (s, i) => {
    const reader = harnessFor(s.kind)?.transcript;
    if (s.path && reader && i === sessions.length - 1 && s.block === history?.current) watch?.(s.block, s.path);
    const log = s.path && reader ? await readTranscript(s.path, reader.parser, s.path, group) : null;
    return { session: s, log };
  }));
  const parts = loaded.map(part => ({ ...part, length: part.log?.parser.out.length ?? 0 }));
  const lastPart = parts.at(-1);
  const last = lastPart?.log;
  const current = lastPart?.session;
  const binding = last?.fileId && current?.session && current.block === blockId && history?.current === blockId
    ? { block: blockId, kind: current.kind, session: current.session } : undefined;
  const rev = last?.rev ?? 0;
  // Earlier files are sealed. A late write to one invalidates offsets; the current file still sends ordinary deltas.
  const id = parts.map(({ log, session }, i) => [log?.id, i === parts.length - 1 ? "" : log?.rev, session.switchAt].join(":")).join("/");
  const total = parts.reduce((n, { length, session }) => n + length + Number(!!session.switchAt), 0);
  const continuity = last ? {
    history: createHash("sha256").update(JSON.stringify(parts.map(({ log, session }, i) => [
      session.path, session.kind, session.session, session.switchAt, session.switchModel, log?.fileId,
      i === parts.length - 1 ? null : log?.digest,
    ]))).digest("hex"),
    offset: last.offset,
    digest: last.digest,
  } : undefined;
  // Who typed each user turn: the transcript records Effort's and other blocks' messages as the person's.
  // Each send claims one turn, in order, so the whole chat is read here; only the rows sent are copied.
  const senders = history ? assignSenders(parts.flatMap(p => p.log?.parser.out ?? []), readSent(history.dir), new Set(history.chain)) : null;
  const qualify = (raw: ChatMessage, i: number): ChatMessage => {
    const sender = senders?.get(raw);
    const m = sender ? { ...raw, sender } : raw;
    if (sessions.length === 1) return m;
    const images = m.tool?.images?.map(img => ({ ...img, tool: `${i}:${img.tool}` }));
    return { ...m, id: `${i}:${m.id}`, ...(images && { tool: { ...m.tool!, images } }) };
  };
  if (query && query.log === id && query.before === undefined) {
    if (!last) return { log: id, rev: 0, total, start: total, messages: [], changed: [] };
    const delta = sliceOf(last, { log: last.id, rev: query.rev });
    const offset = total - delta.total, i = parts.length - 1;
    return { ...delta, binding, log: id, total, start: offset + delta.start, continuity, messages: delta.messages.map(m => qualify(m, i)),
      changed: delta.changed.map(([j, m]) => [offset + j, qualify(m, i)]) };
  }
  const previous = query?.continuity;
  const heldStart = query?.before ?? query?.start;
  const restored = typeof heldStart === "number" && Boolean(query?.log && query.log !== id && previous && continuity &&
    previous.history === continuity.history &&
    Number.isSafeInteger(heldStart) && heldStart >= 0 && heldStart <= total &&
    Number.isSafeInteger(previous.offset) && previous.offset >= 0 && previous.offset <= continuity.offset &&
    typeof previous.digest === "string" && previous.digest.length === 64 &&
    (previous.offset === continuity.offset ? previous.digest === continuity.digest :
      lastPart?.session.path && await matchesPrefix(lastPart.session.path, previous.offset, previous.digest)));
  const { start, end } = restored
    ? { start: query?.before === undefined ? heldStart : pageRange(total, heldStart, query.limit).start, end: total }
    : query ? pageRange(total, query.log === id ? query.before : undefined, query.limit) : { start: 0, end: total };
  const messages: ChatMessage[] = [];
  let offset = 0;
  let labels: Map<string, string> | undefined;
  for (const [i, { session: s, log, length }] of parts.entries()) {
    if (s.switchAt) {
      if (offset >= start && offset < end) {
        labels ??= await switchLabels(history!.dir);
        const name = labels.get(`${s.block}/${s.switchAt}`) ?? [harnessName(s.kind), s.switchModel].filter(Boolean).join(" · ");
        messages.push({ id: `switch:${s.block}:${s.switchAt}`, at: s.switchAt, role: "system", text: `Switched to ${name}` });
      }
      offset++;
    }
    const rows = log?.parser.out ?? [];
    for (let j = Math.max(0, start - offset); j < Math.min(length, end - offset); j++) messages.push(qualify(rows[j]!, i));
    offset += length;
  }
  return { ...(binding && { binding }), log: id, rev, total, start, messages, changed: [], continuity, ...(restored && { restored: true as const }) };
}

export async function chatImage(stateDir: string, blockId: string, tool: string, index: number) {
  const match = /^(?:(\d+):)?([\w-]{1,128})$/.exec(tool);
  if (!match) throw new Error("bad tool id");
  const s = (await recordedHistory(stateDir, blockId))?.sessions[Number(match[1] ?? 0)];
  const reader = s && harnessFor(s.kind)?.transcript;
  if (!s?.path || !reader) throw new Error("no transcript for this image");
  return reader.image(s.path, match[2]!, index);
}
