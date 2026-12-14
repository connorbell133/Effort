import { randomUUID } from "node:crypto";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { chatSlice } from "../adapters/transcriptHistory.ts";
import type { TranscriptSlice } from "../shared/effort.ts";
import { EngineError, type EngineParams } from "../shared/engineProtocol.ts";
import { loadConfig, stateDir } from "./core.ts";

type Params = EngineParams<"terminal.history">;
type Request = { id: number; params: Params };
type Reply = { id: number; result: TranscriptSlice } | { id: number; error: string };
const kind = "effort-terminal-history";
const maxPending = 8;

export function createTerminalHistoryReader() {
  let peer: Worker | undefined;
  let closed = false;
  let sequence = 0;
  const pending = new Map<number, { done: (value: TranscriptSlice) => void; fail: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  function disconnect(worker: Worker, reason: string) {
    if (peer !== worker) return;
    peer = undefined;
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.fail(new EngineError("operation_failed", reason));
    }
    pending.clear();
  }

  function start() {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { kind, epoch: randomUUID() }, execArgv: [],
    });
    peer = worker;
    worker.on("message", (reply: Reply) => {
      if (peer !== worker) return;
      const request = pending.get(reply.id);
      if (!request) return;
      pending.delete(reply.id);
      clearTimeout(request.timer);
      if ("error" in reply) request.fail(new EngineError("operation_failed", reply.error));
      else request.done(reply.result);
      if (!pending.size) worker.unref();
    });
    worker.once("error", () => disconnect(worker, "The terminal history reader failed."));
    worker.once("exit", () => disconnect(worker, "The terminal history reader exited."));
    return worker;
  }

  return {
    async query(params: Params): Promise<TranscriptSlice> {
      if (closed || pending.size >= maxPending)
        throw new EngineError("operation_failed", "The terminal history reader is busy or closed.");
      const worker = peer ?? start();
      worker.ref();
      const id = ++sequence;
      return new Promise((done, fail) => {
        const timer = setTimeout(() => {
          disconnect(worker, "The terminal history read timed out.");
          void worker.terminate();
        }, 25_000);
        pending.set(id, { done, fail, timer });
        try { worker.postMessage({ id, params } satisfies Request); }
        catch {
          disconnect(worker, "The terminal history request could not be sent.");
          void worker.terminate();
        }
      });
    },
    async close(): Promise<void> {
      closed = true;
      const worker = peer;
      if (!worker) return;
      disconnect(worker, "The terminal history reader closed.");
      await worker.terminate();
    },
  };
}

if (!isMainThread && workerData?.kind === kind) {
  const prefix = workerData.epoch + "/";
  parentPort!.on("message", async ({ id, params }: Request) => {
    try {
      const cfg = loadConfig(params.effort, { allowPath: false });
      if (!cfg._path) throw Error("Select a configured effort.");
      const query = { ...params.query };
      // Cursors from another reader instance must never be mistaken for a cached revision.
      if (query.log?.startsWith(prefix)) query.log = query.log.slice(prefix.length);
      const result = await chatSlice(stateDir, params.block, query, undefined, cfg.state);
      parentPort!.postMessage({ id, result: { ...result, log: prefix + result.log } } satisfies Reply);
    } catch {
      parentPort!.postMessage({ id, error: "Could not read this effort's terminal history." } satisfies Reply);
    }
  });
}
