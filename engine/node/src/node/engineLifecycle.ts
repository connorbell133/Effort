import { spawn } from "node:child_process";
import { closeSync, lstatSync, openSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { acquireLock, serveSocketPath, stateDir, tryAcquireLock, serveLockPath, type Bag } from "../engine/core.ts";
import { installedEngineExecutable } from "./installedEngine.ts";
import { recoverStaleOwner, STUCK_OWNER_EXIT } from "./serveLock.ts";

export type EngineConnectionMode = "connect-only" | "start-if-needed" | "offline";
type ConnectionOptions = {
  mode: EngineConnectionMode;
  target: "local" | "remote";
  timeoutMs?: number;
  signal?: AbortSignal;
};
export type EngineConnection = { socket: Socket; buffered: string };

/** Finder, launchd and CLI owners can inherit a PATH without the Rex desktop's managed binary. */
export function ownerPath(path: string | undefined, platform = process.platform, home = homedir()) {
  if (platform !== "darwin") return path;
  const managed = join(home, "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS");
  const current = path ?? "/usr/bin:/bin";
  if (current.split(":").includes(managed)) return current;
  return current ? current + ":" + managed : managed;
}

function connect(signal: AbortSignal): Promise<Socket | null> {
  signal.throwIfAborted();
  const prior = lstatSync(serveSocketPath, { throwIfNoEntry: false });
  if (!prior) return Promise.resolve(null);
  if (!prior.isSocket() || prior.uid !== process.getuid?.())
    return Promise.reject(Error("Cannot use the Effort socket at " + serveSocketPath + ". Check its ownership and file type."));
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: serveSocketPath, allowHalfOpen: true });
    const abort = () => finish(signal.reason);
    const fail = (error: NodeJS.ErrnoException) => finish(error.code === "ECONNREFUSED" || error.code === "ENOENT" ? null : error);
    function cleanup() {
      signal.removeEventListener("abort", abort);
      socket.removeListener("error", fail);
    }
    function finish(error: unknown) {
      cleanup();
      socket.destroy();
      if (error === null) resolve(null);
      else reject(error);
    }
    signal.addEventListener("abort", abort, { once: true });
    socket.once("error", fail);
    socket.once("connect", () => {
      cleanup();
      resolve(socket);
    });
  });
}

/** Whether something accepts connections on serve.sock now, without identifying or starting it. */
export async function socketAccepts(timeoutMs = 1_000) {
  try {
    const socket = await connect(AbortSignal.timeout(timeoutMs));
    socket?.destroy();
    return !!socket;
  } catch {
    return false;
  }
}

// The Mac app requires a TypeScript owner. Ping also identifies older listeners
// that wait until Rex connects before announcing link state.
const foreign = (message: string) => Object.assign(new Error(message), { exitCode: 78 });
async function identify(socket: Socket, signal: AbortSignal) {
  signal.throwIfAborted();
  const id = "rex-effort-runtime-" + process.pid;
  const answer = await new Promise<{ runtime?: string; buffered: string }>((resolve, reject) => {
    let buffered = "",
      carry = "";
    const timer = setTimeout(
      // An older service answers ping without a runtime. One that says nothing hangs, whatever its version.
      () => finish(Object.assign(new Error("The running rex-effort service did not identify itself. Restart it and reconnect."),
        { exitCode: STUCK_OWNER_EXIT })),
      7000,
    );
    const abort = () => finish(signal.reason);
    const cleanup = () => {
      signal.removeEventListener("abort", abort);
      clearTimeout(timer);
      socket.pause();
      socket.off("data", read);
      socket.off("error", finish);
      socket.off("end", end);
    };
    function finish(e: Error) {
      cleanup();
      reject(e);
    }
    function end() {
      // It ended, which says nothing of its version: an older service answers.
      finish(new Error("The running rex-effort service closed during startup."));
    }
    function read(chunk: string) {
      carry += chunk;
      for (let ix = carry.indexOf("\n"); ix >= 0; ix = carry.indexOf("\n")) {
        const line = carry.slice(0, ix + 1);
        carry = carry.slice(ix + 1);
        let msg: Bag;
        try {
          msg = JSON.parse(line);
        } catch {
          finish(foreign("The rex-effort service returned invalid JSON"));
          return;
        }
        if (msg.id === id) {
          cleanup();
          resolve({ runtime: msg.result?.runtime, buffered: buffered + carry });
          return;
        }
        buffered += line;
      }
    }
    signal.addEventListener("abort", abort, { once: true });
    socket.setEncoding("utf8");
    socket.on("data", read);
    socket.once("error", finish);
    socket.once("end", end);
    socket.write(JSON.stringify({ id, op: "ping" }) + "\n");
  });
  if (answer.runtime !== "typescript")
    throw foreign(
      "A legacy rex-effort service owns the socket. Restart that service with the TypeScript CLI and reconnect.",
    );
  return answer.buffered;
}

async function startDaemon() {
  const executable = installedEngineExecutable();
  const fd = openSync(join(stateDir, "serve.log"), "a", 0o600);
  try {
    const child = spawn(process.execPath, [executable, "serve", "--daemon"], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: { ...process.env, PATH: ownerPath(process.env.PATH), REX_EFFORT_CONNECT_DAEMON: "1" },
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
  } finally {
    closeSync(fd);
  }
}

async function connectOrStart(mode: Exclude<EngineConnectionMode, "offline">, signal: AbortSignal) {
  let socket = await connect(signal);
  if (socket || mode === "connect-only") return socket;

  const release = await acquireLock(join(stateDir, "serve.start.lock"), false, signal);
  try {
    socket = await connect(signal);
    let started = false;
    let heldSince = Date.now();
    while (!socket) {
      if (!started) {
        const owner = tryAcquireLock(serveLockPath);
        if (owner) {
          owner();
          await startDaemon();
          started = true;
        } else if (await recoverStaleOwner({ heldSince, signal }) === "recovered") {
          heldSince = Date.now();
          continue;
        }
      }
      await delay(75, undefined, { signal });
      socket = await connect(signal);
    }
    return socket;
  } finally {
    release?.();
  }
}

/** Connect to the private socket before any operation is dispatched. Only a local start may create a daemon. */
export async function openEngineConnection(options: ConnectionOptions): Promise<EngineConnection | null> {
  if (options.target === "remote" || options.mode === "offline") return null;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 10_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let socket: Socket | null = null;
  try {
    socket = await connectOrStart(options.mode, signal);
    if (!socket) return null;
    return { socket, buffered: await identify(socket, signal) };
  } catch (error) {
    socket?.destroy();
    if (timeout.aborted && !options.signal?.aborted)
      throw Error("The Effort engine did not become ready. Check " + join(stateDir, "serve.log") + " and retry.", { cause: error });
    throw error;
  }
}

/** SDK transports can attach independently after the lifetime-independent daemon is available. */
export async function ensureEngineSocket(options: ConnectionOptions): Promise<string | undefined> {
  const connection = await openEngineConnection(options);
  if (!connection) return undefined;
  connection.socket.destroy();
  return serveSocketPath;
}

export type LiveOwner = { implementation: string | null; operations: readonly string[] | null };

/**
 * Identify the owner on the local socket without starting one. `operations` is null for an owner that predates
 * versioned capabilities. Resolves null when nothing owns the socket or the owner does not answer in time.
 */
export async function probeLiveOwner(timeoutMs = 7000): Promise<LiveOwner | null> {
  const signal = AbortSignal.timeout(timeoutMs);
  let socket: Socket | null = null;
  try {
    socket = await connect(signal);
    if (!socket) return null;
    const live = socket;
    const id = "rex-effort-owner-probe-" + process.pid;
    const result = await new Promise<Bag | null>(resolve => {
      let carry = "";
      const finish = (value: Bag | null) => {
        signal.removeEventListener("abort", stop);
        live.off("data", read);
        resolve(value);
      };
      const stop = () => finish(null);
      function read(chunk: string) {
        carry += chunk;
        for (let ix = carry.indexOf("\n"); ix >= 0; ix = carry.indexOf("\n")) {
          const line = carry.slice(0, ix);
          carry = carry.slice(ix + 1);
          try {
            const message = JSON.parse(line);
            if (message?.id === id) return finish(message.result && typeof message.result === "object" ? message.result : null);
          } catch {
            return finish(null);
          }
        }
      }
      signal.addEventListener("abort", stop, { once: true });
      live.setEncoding("utf8");
      live.on("data", read);
      live.once("error", stop);
      live.once("end", stop);
      live.write(JSON.stringify({ id, op: "ping" }) + "\n");
    });
    if (!result || result.runtime !== "typescript") return null;
    const implementation = typeof result.implementation === "string" && result.implementation ? result.implementation : null;
    const protocol = result.protocol;
    const operations = protocol && typeof protocol === "object" && Array.isArray(protocol.operations)
      ? protocol.operations.filter((op: unknown): op is string => typeof op === "string") : null;
    return { implementation, operations };
  } catch {
    return null;
  } finally {
    socket?.destroy();
  }
}
