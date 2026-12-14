import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { BlockSession, TranscriptQuery, TranscriptSlice } from "@effort/ui/bridge";
import { engineEntry, loginPath } from "./cli.ts";

type Readers = {
  slice: [block: { block: string; query: TranscriptQuery | null }, result: TranscriptSlice];
  image: [block: { block: string; tool: string; index: number }, result: string];
  session: [block: { block: string }, result: BlockSession | null];
};

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timeout: NodeJS.Timeout };

export function desktopTranscript(changed: (block: string) => void) {
  let peer: ReturnType<typeof start> | undefined;
  let stopped = false;

  function start() {
    const child = spawn(process.execPath, [engineEntry(), "desktop-transcript"], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "pipe", "inherit"],
    });
    const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const pending = new Map<number, Pending>();
    const observed = new Set<string>();
    let next = 0;
    let closed = false;
    const connection = { call, close };
    function close(error = new Error("The engine transcript reader closed.")) {
      if (closed) return;
      closed = true;
      if (peer === connection) peer = undefined;
      output.close();
      child.stdin.end();
      for (const request of pending.values()) {
        clearTimeout(request.timeout);
        request.reject(error);
      }
      pending.clear();
      if (!stopped) for (const block of observed) changed(block);
    }
    child.once("error", close);
    child.once("close", () => close());
    child.stdin.on("error", close);
    output.on("error", close);
    output.on("line", line => {
      let reply: { id?: number; result?: unknown; error?: string; changed?: string };
      try { reply = JSON.parse(line); } catch { return; }
      if (!reply || typeof reply !== "object") return;
      if (typeof reply.changed === "string") changed(reply.changed);
      const request = reply.id === undefined ? undefined : pending.get(reply.id);
      if (!request) return;
      pending.delete(reply.id!);
      clearTimeout(request.timeout);
      if (reply.error) request.reject(new Error(reply.error));
      else request.resolve(reply.result);
    });
    function call<K extends keyof Readers>(op: K, params: Readers[K][0]): Promise<Readers[K][1]> {
      const id = ++next;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => close(new Error("The engine transcript reader timed out.")), 30_000);
        pending.set(id, {
          resolve(value) {
            if (op !== "image") observed.add(params.block);
            resolve(value as Readers[K][1]);
          },
          reject, timeout,
        });
        child.stdin.write(JSON.stringify({ id, op, ...params }) + "\n");
      });
    }
    return connection;
  }

  return {
    async read<K extends keyof Readers>(op: K, params: Readers[K][0]): Promise<Readers[K][1]> {
      await loginPath();
      if (stopped) throw Error("The engine transcript reader closed.");
      return (peer ??= start()).call(op, params);
    },
    stop() {
      stopped = true;
      peer?.close();
    },
  };
}
