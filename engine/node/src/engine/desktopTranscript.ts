import { randomUUID } from "node:crypto";
import { watch, watchFile, unwatchFile, type FSWatcher, type StatsListener } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { harnessFor } from "../adapters/harness/index.ts";
import { chatImage, chatSlice, recordedLog } from "../adapters/transcriptHistory.ts";
import type { TranscriptQuery } from "../shared/effort.ts";
import { engineRecord, engineRequestId } from "../shared/engineProtocol.ts";
import { stateDir } from "./core.ts";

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

/** A local, read-only adjunct to the engine owner. It keeps its parser cursors for the life of one desktop connection. */
export async function serveDesktopTranscript() {
  const prefix = randomUUID() + "/";
  const watched = new Map<string, FileWatch>();
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let stopped = false;
  const output = (message: object) => {
    if (!stopped) process.stdout.write(JSON.stringify(message) + "\n");
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    input.close();
    for (const [path, file] of watched) {
      file.watcher?.close();
      unwatchFile(path, file.listener);
    }
  };
  const subscribe = (block: string, path: string) => {
    if (stopped) return;
    let file = watched.get(path);
    const changed = () => {
      for (const block of file?.blocks ?? []) output({ changed: block });
    };
    if (!file) {
      const listener: StatsListener = (current, previous) => {
        if (current.mtimeMs !== previous.mtimeMs || current.size !== previous.size) changed();
      };
      file = { blocks: new Set(), listener };
      watched.set(path, file);
      watchFile(path, { interval: 2000, persistent: false }, listener);
    }
    file.blocks.add(block);
    if (file.watcher) return;
    const entry = file;
    const reset = () => {
      entry.watcher?.close();
      entry.watcher = undefined;
    };
    try {
      entry.watcher = watch(path, { persistent: false }, event => {
        if (event === "rename") reset();
        changed();
      });
      entry.watcher.on("error", reset);
    } catch {
      // The file may be between the hook recording its path and the harness creating it. The stat poll still runs.
    }
  };
  async function read(request: Record<string, unknown>) {
    const { op, block, query, tool, index } = request;
    if (typeof block !== "string" || !/^block:[\w-]{1,64}$/.test(block))
      throw Error("Expected a recorded Rex block.");
    switch (op) {
      case "slice": {
        const params = historyQuery(query);
        if (params?.log?.startsWith(prefix)) params.log = params.log.slice(prefix.length);
        const result = await chatSlice(stateDir, block, params, subscribe);
        return { ...result, log: prefix + result.log };
      }
      case "image": {
        if (typeof tool !== "string" || typeof index !== "number" || !Number.isSafeInteger(index) || index < 0)
          throw Error("Expected a transcript image reference.");
        return chatImage(stateDir, block, tool, index);
      }
      case "session": {
        const saved = await recordedLog(stateDir, block);
        const session = saved && harnessFor(saved.kind)?.session;
        if (!saved || !session) return null;
        subscribe(block, saved.path);
        return session(saved.path, saved.session, homedir());
      }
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
