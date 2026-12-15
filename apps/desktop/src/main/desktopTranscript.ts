import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { BlockSession, TranscriptQuery, TranscriptSlice } from "@effort/ui/bridge";
import { installedEngineInvocation, loginPath } from "./cli.ts";
import { desktopHelperRoute, type DesktopHelperOwner } from "./desktopHelperCompatibility.ts";

type Readers = {
  slice: [block: { block: string; query: TranscriptQuery | null }, result: TranscriptSlice];
  image: [block: { block: string; tool: string; index: number }, result: string];
  session: [block: { block: string }, result: BlockSession | null];
};

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timeout: NodeJS.Timeout };

function installedTranscriptReader(changed: (block: string) => void) {
  let peer: ReturnType<typeof start> | undefined;
  let stopped = false;

  function start() {
    const { file, args, env } = installedEngineInvocation(["desktop-transcript"]);
    const child = spawn(file, args, { env, stdio: ["pipe", "pipe", "inherit"] });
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
    async read<K extends keyof Readers>(op: K, params: Readers[K][0], assertCurrent: () => void): Promise<Readers[K][1]> {
      await loginPath();
      assertCurrent();
      if (stopped) throw Error("The engine transcript reader closed.");
      return (peer ??= start()).call(op, params);
    },
    reset: () => peer?.close(),
    stop() {
      stopped = true;
      peer?.close();
    },
  };
}

type Target = { host: string; effort: string; block: string };
const emptySlice: TranscriptSlice = { log: "", rev: 0, total: 0, start: 0, messages: [], changed: [] };
type TranscriptOwner = DesktopHelperOwner & {
  locate(block: string): Promise<string | null>;
  read<K extends keyof Readers>(op: K, params: Readers[K][0] & { effort: string }): Promise<Readers[K][1]>;
  subscribe(listener: { changed(target: Omit<Target, "host">): void; disconnected(): void }): () => void;
};
const transcriptCapabilities = ["transcript.resolve", "transcript.slice", "transcript.image", "transcript.session"];

/** The resolver pins each read and its observers to the negotiated connection for the requested host. */
export function desktopTranscript(changed: (block: string) => void,
  resolve: (host: string) => Promise<TranscriptOwner>) {
  const helper = installedTranscriptReader(changed);
  const peers = new Map<symbol, { off(): void; observed: Map<string, string> }>();
  let stopped = false;
  let helperOwner: symbol | undefined;
  let detachHelper: (() => void) | undefined;
  const keyOf = ({ effort, block }: Omit<Target, "host">) => JSON.stringify([effort, block]);
  const qualified = (block: string, host: string) => host === "local" ? block : block + "@" + host;

  function observe(owner: TranscriptOwner, target: Target) {
    owner.assertCurrent();
    const generation = owner.generation;
    let peer = peers.get(generation);
    if (!peer) {
      const observed = new Map<string, string>();
      let unsubscribe: (() => void) | undefined;
      peer = { observed, off: () => unsubscribe?.() };
      peers.set(generation, peer);
      unsubscribe = owner.subscribe({
        changed(update) {
          const block = observed.get(keyOf(update));
          if (peers.has(generation) && block) changed(block);
        },
        disconnected() {
          if (!peers.has(generation)) return;
          peers.delete(generation);
          unsubscribe?.();
          if (!stopped) for (const block of new Set(observed.values())) changed(block);
        },
      });
      if (!peers.has(generation)) unsubscribe();
    }
    const key = keyOf(target);
    peer.observed.delete(key);
    if (peer.observed.size >= 64) peer.observed.delete(peer.observed.keys().next().value!);
    peer.observed.set(key, qualified(target.block, target.host));
  }

  return {
    async read<K extends keyof Readers>(op: K, params: Readers[K][0] & { effort?: string; host?: string }): Promise<Readers[K][1]> {
      if (stopped) throw Error("The engine transcript reader closed.");
      const { host = "local", effort: requestedEffort, ...args } = params;
      if (!/^block:[\w-]{1,64}$/.test(params.block)) throw Error("Select a transcript block on its owning host.");
      const owner = await resolve(host);
      if (stopped) throw Error("The engine transcript reader closed.");
      if (desktopHelperRoute(owner, host, transcriptCapabilities) === "helper") {
        if (helperOwner !== owner.generation) {
          detachHelper?.();
          helper.reset();
          helperOwner = owner.generation;
          detachHelper = owner.onDisconnect(() => {
            helperOwner = undefined;
            helper.reset();
          });
        }
        return helper.read(op, args as Readers[K][0], owner.assertCurrent);
      }
      const effort = requestedEffort ?? await owner.locate(params.block);
      owner.assertCurrent();
      if (stopped) throw Error("The engine transcript reader closed.");
      if (!effort) {
        if (op === "image") throw Error("No transcript for this image.");
        return (op === "slice" ? emptySlice : null) as Readers[K][1];
      }
      if (op !== "image") observe(owner, { effort, host, block: params.block });
      return owner.read(op, { ...args, effort } as Readers[K][0] & { effort: string });
    },
    stop() {
      stopped = true;
      detachHelper?.();
      helper.stop();
      for (const peer of peers.values()) peer.off();
      peers.clear();
    },
  };
}
