import type { ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import { createInterface } from "node:readline";
import type { Patch } from "../shared/effort.ts";

/** A Rex event as `rex-effort serve` pushes it: never a client join / leave. */
export interface RexEvent {
  event: string;
  session?: string;
  block?: string;
}

/**
 * Requests, answers and Rex events as JSON lines over a serve child or Unix socket.
 * Reconnect after close. Requests only run while the peer reports its Rex link is up.
 */
type Peer = ChildProcess | Socket;

export function serveLink(opts: {
  start: () => Peer | Promise<Peer>;
  onEvent: (e: RexEvent) => void;
  engine?: string;
  onPatch?: (p: Patch) => void;
  onState: (up: boolean) => void;
  retryMs?: number;
  timeoutMs?: number;
}) {
  let child: Peer | null = null;
  let connecting = false;
  const writer = () => child && ("stdin" in child ? child.stdin : child);
  let up = false;
  let stopped = false;
  let next = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  const setUp = (v: boolean) => {
    if (v !== up) opts.onState((up = v));
  };
  const failAll = (why: string) => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error(why));
      pending.delete(id);
    }
  };
  const retry = () => { if (!stopped) setTimeout(launch, opts.retryMs ?? 500); };
  const launch = () => {
    if (stopped || child || connecting) return;
    const peer = opts.start();
    if (peer instanceof Promise) {
      connecting = true;
      peer.then(attach, retry).finally(() => { connecting = false; });
    } else attach(peer);
  };
  const attach = (c: Peer) => {
    if (stopped) {
      if ("stdin" in c) c.stdin?.end();
      else c.destroy();
      return;
    }
    child = c;
    c.on("error", () => {}); // not installed or not runnable: "close" follows, and the retry
    if ("stdin" in c) c.stdin?.on("error", () => {}); // it died mid-write: "close" says so
    createInterface({ input: "stdout" in c ? c.stdout! : c }).on("error", () => {}).on("line", (line) => {
      if (stopped || child !== c) return;
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (!m || typeof m !== "object") return;
      if (m.link) {
        const ready = m.link === "up" && (!opts.engine || m.engine === opts.engine);
        if (!ready) failAll("Rex link down");
        setUp(ready);
      } else if (m.event && (!opts.engine || up)) opts.onEvent(m.event);
      else if (m.patch && (!opts.engine || up)) opts.onPatch?.(m.patch);
      else if (pending.has(m.id)) {
        const p = pending.get(m.id)!;
        pending.delete(m.id);
        clearTimeout(p.timer);
        if ("error" in m) p.reject(new Error(String(m.error)));
        else p.resolve(m.result ?? null);
      }
    });
    c.on("close", () => {
      if (child !== c) return;
      child = null;
      setUp(false);
      failAll("rex-effort serve exited");
      retry();
    });
  };
  return {
    start: launch,
    up: () => up,
    pid: () => child && "pid" in child ? child.pid : undefined,
    request<T>(op: string, params: object = {}): Promise<T> {
      const input = writer();
      if (!up || !input?.writable) return Promise.reject(new Error(opts.engine ? "TypeScript engine is disconnected" : "rex-effort serve is not up"));
      const id = next++;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`rex-effort serve: no answer to ${op}`));
        }, opts.timeoutMs ?? 30_000);
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
        input.write(`${JSON.stringify({ ...params, id, op })}\n`);
      });
    },
    /** Quit: its stdin closes, and serve exits with its Rex link child. */
    stop() {
      stopped = true;
      setUp(false);
      failAll("rex-effort serve stopped");
      if (child && !("stdin" in child)) child.destroy();
      else child?.stdin?.end();
    },
  };
}
