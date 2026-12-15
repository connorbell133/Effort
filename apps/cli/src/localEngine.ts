import { spawn, type ChildProcess } from "node:child_process";
import { lstatSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { bundledEngine } from "./shell/engineExecutable.ts";
import { createClient, EngineError, type Client, type EngineOperation, type EngineParams } from "@effort/client-ts";
import { socketTransport } from "@effort/client-ts/node";

export { canUseLegacyPath, EngineError } from "@effort/client-ts";

const CONNECT_MS = 10_000;
const socketPath = () => {
  const path = process.env.REX_EFFORT_STATE || "~/.local/state/rex-effort";
  return resolve(path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path, "serve.sock");
};

function ownedSocket(path: string) {
  const state = lstatSync(path, { throwIfNoEntry: false });
  if (!state) return false;
  if (!state.isSocket() || state.uid !== process.getuid?.()) throw Error("The Effort socket is not owned by this user: " + path);
  return true;
}

export function hasCliOwnerSocket() {
  // An older or invalid listener must still be inspected before a startup decision.
  return lstatSync(socketPath(), { throwIfNoEntry: false })?.isSocket() ?? false;
}

async function ownerIsListening(path: string): Promise<boolean> {
  if (!ownedSocket(path)) return false;
  return new Promise(resolve => {
    const socket = createConnection({ path });
    socket.once("connect", () => {
      // Close our input and drain the greeting so the listener sees an ordinary EOF.
      socket.resume();
      socket.end();
      resolve(true);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code !== "ENOENT" && error.code !== "ECONNREFUSED"));
    socket.setTimeout(250, () => {
      socket.destroy();
      resolve(true);
    });
    socket.unref();
  });
}

export function terminalCaller(effort: string): EngineParams<"caller.resolve"> {
  const block = process.env.REX_BLOCK;
  const session = process.env.REX_SESSION;
  return { effort: effort || undefined, block, session };
}

/** Connect directly while an owner is already running. The launcher is used only when startup is needed. */
export async function withCliEngine<T>(
  work: (client: Client, waitFor: (operation: EngineOperation) => Promise<void>) => Promise<T>,
  { startIfNeeded = true, operation = "caller.resolve", signal, keepOwner = false }: {
    startIfNeeded?: boolean; operation?: EngineOperation; signal?: AbortSignal; keepOwner?: boolean;
  } = {},
): Promise<T> {
  const path = socketPath();
  const client = createClient({ connect: socketTransport(path) });
  const deadline = performance.now() + CONNECT_MS;
  let launcher: ChildProcess | undefined;
  let launchError: Error | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let nextStartupCheck = performance.now() + 1000;
  let checkingOwner = false;
  let stopped = false;
  async function startOwner() {
    const { engineInvocation } = await import("@effort/client-ts/node/launcher");
    if (stopped || signal?.aborted) return;
    const bundled = bundledEngine();
    // The executable arbitrates startup on the same state lease across callers.
    const { file, args, env } = engineInvocation(["serve", "--connect"], {
      executable: process.env.REX_EFFORT_ENGINE_EXECUTABLE,
      bundledNode: bundled ? { entry: bundled } : undefined,
    });
    launchError = undefined;
    const child = launcher = spawn(file, args, { env, stdio: ["pipe", "ignore", "ignore"], shell: false });
    child.once("error", error => { launchError = error; });
    child.once("close", () => { if (launcher === child) launcher = undefined; });
  }
  async function startIfOwnerLost() {
    if (!startIfNeeded || checkingOwner || launcher || client.connectionState() !== "disconnected" ||
        performance.now() < nextStartupCheck) return;
    checkingOwner = true;
    nextStartupCheck = performance.now() + 1000;
    try {
      if (!await ownerIsListening(path) && client.connectionState() === "disconnected") await startOwner();
    } finally { checkingOwner = false; }
  }
  async function waitFor(operation: EngineOperation) {
    signal?.throwIfAborted();
    while (!client.ready(operation)) {
      if (launchError) throw launchError;
      if (performance.now() >= deadline) {
        const message = "Start or update the Effort engine and try again.";
        // A reachable owner that cannot satisfy readiness must keep control of managed commands.
        if (client.connectionState() !== "disconnected" || await ownerIsListening(path)) throw Error(message);
        throw new EngineError("unavailable_before_dispatch", message);
      }
      if (ownedSocket(path)) client.start();
      await startIfOwnerLost();
      await delay(25);
      signal?.throwIfAborted();
    }
  }
  try {
    signal?.throwIfAborted();
    if (ownedSocket(path)) client.start();
    else if (startIfNeeded) await startOwner();
    else throw new EngineError("unavailable_before_dispatch", "Start the Effort engine before running this command.");
    await waitFor(operation);
    if (keepOwner) {
      keepAlive = setInterval(() => {
        void startIfOwnerLost().catch(error => { launchError = error; });
      }, 1000);
    }
    return await work(client, waitFor);
  } finally {
    stopped = true;
    clearInterval(keepAlive);
    client.stop();
    launcher?.stdin?.destroy();
    launcher?.kill();
  }
}
