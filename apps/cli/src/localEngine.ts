import { spawn, type ChildProcess } from "node:child_process";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { privateEngineInvocation } from "./shell/privateEngine.ts";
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

/** The private executable arbitrates startup on the same state lease across clients. */
function bootstrap(): ChildProcess {
  const [entry, args] = privateEngineInvocation(["serve", "--connect"]);
  return spawn(entry, args, { stdio: ["pipe", "ignore", "ignore"], shell: false });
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
  const waiting = performance.now();
  function startOwner() {
    launchError = undefined;
    const child = launcher = bootstrap();
    child.once("error", error => { launchError = error; });
    child.once("close", () => { if (launcher === child) launcher = undefined; });
  }
  async function waitFor(operation: EngineOperation) {
    signal?.throwIfAborted();
    while (!client.ready(operation)) {
      if (launchError) throw launchError;
      if (performance.now() >= deadline) {
        throw new EngineError("unavailable_before_dispatch", "Start or update the Effort engine and try again.");
      }
      if (ownedSocket(path)) client.start();
      if (startIfNeeded && !launcher && client.connectionState() === "disconnected" && performance.now() - waiting >= 1000) startOwner();
      await delay(25);
      signal?.throwIfAborted();
    }
  }
  try {
    signal?.throwIfAborted();
    if (ownedSocket(path)) client.start();
    else if (startIfNeeded) startOwner();
    else throw new EngineError("unavailable_before_dispatch", "Start the Effort engine before running this command.");
    await waitFor(operation);
    if (keepOwner) {
      keepAlive = setInterval(() => {
        if (client.connectionState() === "disconnected" && !launcher) startOwner();
      }, 1000);
    }
    return await work(client, waitFor);
  } finally {
    clearInterval(keepAlive);
    client.stop();
    launcher?.stdin?.destroy();
    launcher?.kill();
  }
}
