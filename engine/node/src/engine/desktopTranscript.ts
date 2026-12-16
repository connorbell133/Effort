import { randomUUID } from "node:crypto";
import { watch, watchFile, unwatchFile, type FSWatcher, type StatsListener } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import { createInterface } from "node:readline";
import { harnessFor } from "../adapters/harness/index.ts";
import { chatImage, chatSlice, recordedHistory, recordedLog } from "../adapters/transcriptHistory.ts";
import type { BlockSession, TranscriptQuery, TranscriptSlice } from "../shared/effort.ts";
import { EngineError, engineRecord, engineRequestId } from "../shared/engineProtocol.ts";
import { configFiles, DamagedFileError, loadConfig, stateDir } from "./core.ts";

type FileWatch = { blocks: Set<string>; listener: StatsListener; watcher?: FSWatcher };

function historyQuery(input: unknown): TranscriptQuery | null {
  if (input === null) return null;
  if (!engineRecord(input)) return {};
  const query: TranscriptQuery = {};
  if (typeof input.log === "string") query.log = input.log;
  for (const key of ["rev", "before", "start", "limit"] as const) {
    const value = input[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) query[key] = value;
  }
  const token = input.continuity;
  if (engineRecord(token) && typeof token.history === "string" && /^[a-f\d]{64}$/.test(token.history)
    && typeof token.digest === "string" && /^[a-f\d]{64}$/.test(token.digest)
    && typeof token.offset === "number" && Number.isSafeInteger(token.offset) && token.offset >= 0) {
    query.continuity = { history: token.history, digest: token.digest, offset: token.offset };
  }
  return query;
}

export type TranscriptTarget = { effort: string; block: string };
export type TranscriptRequests = {
  "transcript.resolve": [{ block: string }, { effort: string } | null];
  "transcript.slice": [TranscriptTarget & { query?: TranscriptQuery | null }, TranscriptSlice];
  "transcript.image": [TranscriptTarget & { tool: string; index: number }, string];
  "transcript.session": [TranscriptTarget, BlockSession | null];
};

const exactBlock = (value: unknown): value is string =>
  typeof value === "string" && /^block:[\w-]{1,64}$/.test(value);
const imageRef = /^(?:(\d+):)?([\w-]{1,128})$/;
const imageIndex = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Resolve block-only bridge calls to one recorded effort while Rex is offline as well. */
export async function resolveDesktopTranscript(block: string) {
  const efforts = configFiles().map(file => basename(file, ".json"));
  let found: string | undefined;
  for (let from = 0; from < efforts.length; from += 4) {
    const batch = await Promise.all(efforts.slice(from, from + 4).map(async effort => {
      try {
        const { state } = loadConfig(effort, { allowPath: false });
        return typeof state === "string" && state && await recordedHistory(stateDir, block, state) ? effort : null;
      } catch (error) {
        // One effort whose files cannot be read must not hide every other effort's transcripts (EFT-314). Doctor and
        // that effort's own row name the file; here it is skipped.
        if (error instanceof DamagedFileError) {
          console.error("transcript.resolve: skipped effort " + effort + ": " + error.message);
          return null;
        }
        throw error;
      }
    })).catch(error => {
      throw new EngineError("operation_failed", "Could not resolve this block's transcript: " + (error as Error).message);
    });
    for (const effort of batch) {
      if (!effort) continue;
      if (found) throw new EngineError("operation_failed", "This block has a transcript in more than one effort. Select the effort.");
      found = effort;
    }
  }
  return found ? { effort: found } : null;
}

function scopedHistoryQuery(input: unknown): TranscriptQuery | null {
  if (input === undefined) return {};
  if (input === null) return null;
  const query = historyQuery(input);
  if (!engineRecord(input) || Object.keys(input).some(key => !Object.hasOwn(query!, key))
    || (query?.log !== undefined && (query.log.length > 2048 || query.log.includes("\0")))
    || (query?.limit !== undefined && (query.limit < 1 || query.limit > 100))
    || (engineRecord(input.continuity) && Object.keys(input.continuity).length !== 3))
    throw new EngineError("invalid_request", "Invalid transcript page or continuity cursor.");
  return query;
}

function watchTranscripts(changed: (key: string) => void, limit: number) {
  const watched = new Map<string, FileWatch>();
  const paths = new Map<string, string>();
  let stopped = false;

  function remove(key: string) {
    const path = paths.get(key);
    if (!path) return;
    paths.delete(key);
    const file = watched.get(path);
    if (!file) return;
    file.blocks.delete(key);
    if (!file.blocks.size) {
      file.watcher?.close();
      unwatchFile(path, file.listener);
      watched.delete(path);
    }
  }

  function subscribe(key: string, path: string) {
    if (stopped) return;
    if (paths.get(key) === path) paths.delete(key);
    else remove(key);
    const oldest = paths.keys().next().value;
    if (paths.size >= limit && oldest !== undefined) remove(oldest);
    paths.set(key, path);
    let file = watched.get(path);
    const notify = () => {
      if (watched.get(path) === file) for (const key of file!.blocks) changed(key);
    };
    if (!file) {
      const listener: StatsListener = (current, previous) => {
        if (current.mtimeMs !== previous.mtimeMs || current.size !== previous.size) notify();
      };
      file = { blocks: new Set(), listener };
      watched.set(path, file);
      watchFile(path, { interval: 2000, persistent: false }, listener);
    }
    file.blocks.add(key);
    if (file.watcher) return;
    const entry = file;
    const reset = () => {
      entry.watcher?.close();
      entry.watcher = undefined;
    };
    try {
      entry.watcher = watch(path, { persistent: false }, event => {
        if (event === "rename") reset();
        notify();
      });
      entry.watcher.on("error", reset);
    } catch {
      // The hook may record the path before the harness creates the file. The stat poll still runs.
    }
  }

  return {
    subscribe, remove,
    close() {
      stopped = true;
      for (const key of paths.keys()) remove(key);
    },
  };
}

async function transcriptSlice(block: string, query: TranscriptQuery | null, prefix: string,
  watch: (block: string, file: string) => void, effortState?: string) {
  if (query?.log?.startsWith(prefix)) query.log = query.log.slice(prefix.length);
  const result = await chatSlice(stateDir, block, query, watch, effortState);
  return { ...result, log: prefix + result.log };
}

async function transcriptSession(saved: Awaited<ReturnType<typeof recordedLog>>, watch: (file: string) => void) {
  const session = saved && harnessFor(saved.kind)?.session;
  if (!saved || !session) return null;
  watch(saved.path);
  return session(saved.path, saved.session, homedir());
}

/** Each owner connection owns its cursor namespace and observation set. No caller-supplied filesystem paths. */
export function createTranscriptConnection(changed: (target: TranscriptTarget) => void) {
  const prefix = randomUUID() + "/";
  const watches = watchTranscripts(key => changed(JSON.parse(key) as TranscriptTarget), 64);
  let closed = false;
  let pending = 0;

  type ObservedOperation = Exclude<keyof TranscriptRequests, "transcript.resolve">;
  async function read<K extends ObservedOperation>(op: K, params: TranscriptRequests[K][0]): Promise<TranscriptRequests[K][1]>;
  async function read(op: ObservedOperation, params: unknown): Promise<unknown> {
    if (!engineRecord(params) || typeof params.effort !== "string" || params.effort.length > 8192
      || !/^(?!block:)[^/\\\-\0][^/\\\0]*$/.test(params.effort) || !exactBlock(params.block))
      throw new EngineError("invalid_request", "Select an effort and exact Rex block.");
    const keys = op === "transcript.slice" ? ["query"] : op === "transcript.image" ? ["tool", "index"] : [];
    if (Object.keys(params).some(key => key !== "effort" && key !== "block" && !keys.includes(key)))
      throw new EngineError("invalid_request", "Unexpected transcript read field.");
    const { effort, block } = params;
    if (closed || pending >= 8) throw new EngineError("operation_failed", "The transcript reader is busy or closed.");
    const key = JSON.stringify({ effort, block });
    const observe = (file: string) => watches.subscribe(key, file);
    pending++;
    try {
      const cfg = loadConfig(effort, { allowPath: false });
      if (!cfg._path || typeof cfg.state !== "string" || !cfg.state) throw Error("Select a configured effort.");
      switch (op) {
        case "transcript.slice": {
          let observed = false;
          const result = await transcriptSlice(block, scopedHistoryQuery(params.query), prefix,
            (_block, path) => { observed = true; observe(path); }, cfg.state);
          if (!observed) watches.remove(key);
          // The socket's line framing must never carry an unbounded artifact.
          if (Buffer.byteLength(JSON.stringify(result)) > (8 << 20)) throw Error("Transcript response is too large.");
          return result;
        }
        case "transcript.image": {
          const match = typeof params.tool === "string" && imageRef.exec(params.tool);
          if (!match || !imageIndex(params.index) || params.index > 255) throw new EngineError("invalid_request", "Expected a transcript image reference.");
          const saved = (await recordedHistory(stateDir, block, cfg.state))?.sessions[Number(match[1] ?? 0)];
          const reader = saved && harnessFor(saved.kind)?.transcript;
          if (!saved?.path || !reader) throw Error("No transcript for this image.");
          return await reader.image(saved.path, match[2]!, params.index);
        }
        case "transcript.session": {
          const history = await recordedHistory(stateDir, block, cfg.state);
          const last = history?.sessions.at(-1);
          const saved = last?.path && last.block === history?.current
            ? { path: last.path, kind: last.kind, session: last.session } : null;
          return await transcriptSession(saved, observe);
        }
      }
    } catch (error) {
      if (error instanceof EngineError) throw error;
      // Parser and file errors can contain local paths.
      throw new EngineError("operation_failed", "Could not read this effort's transcript.");
    } finally {
      pending--;
    }
  }

  return { read, close() { closed = true; watches.close(); } };
}

/** A local, read-only adjunct to the engine owner for supported older owners. */
export async function serveDesktopTranscript() {
  const prefix = randomUUID() + "/";
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let stopped = false;
  const output = (message: object) => {
    if (!stopped) process.stdout.write(JSON.stringify(message) + "\n");
  };
  const watches = watchTranscripts(block => output({ changed: block }), Infinity);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    input.close();
    watches.close();
  };

  async function read(request: Record<string, unknown>) {
    const { op, block, query, tool, index } = request;
    if (!exactBlock(block)) throw Error("Expected a recorded Rex block.");
    switch (op) {
      case "slice":
        return transcriptSlice(block, historyQuery(query), prefix, watches.subscribe);
      case "image":
        if (typeof tool !== "string" || !imageIndex(index)) throw Error("Expected a transcript image reference.");
        return chatImage(stateDir, block, tool, index);
      case "session":
        return transcriptSession(await recordedLog(stateDir, block), path => watches.subscribe(block, path));
      default:
        throw Error("Unsupported desktop transcript read.");
    }
  }

  process.stdout.on("error", stop);
  input.on("close", stop);
  for await (const line of input) {
    let request: unknown;
    try { request = JSON.parse(line); } catch { continue; }
    if (!engineRecord(request) || !engineRequestId(request.id)) continue;
    const id = request.id;
    void read(request).then(result => output({ id, result }), error => output({ id, error: String(error.message ?? error) }));
  }
  stop();
}
