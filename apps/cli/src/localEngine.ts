import { spawn, type ChildProcess } from "node:child_process";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createClient, EngineError, type Client, type EngineOperation, type EngineParams } from "@effort/client-ts";
import { socketTransport } from "@effort/client-ts/node";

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
  const repositoryEngine = fileURLToPath(new URL("../../../bin/rex-effort-engine", import.meta.url));
  return spawn(lstatSync(repositoryEngine, { throwIfNoEntry: false }) ? repositoryEngine : "rex-effort-engine",
    ["serve", "--connect"], { stdio: ["pipe", "ignore", "ignore"], shell: false });
}

export function terminalCaller(effort: string): EngineParams<"caller.resolve"> {
  const block = process.env.REX_BLOCK;
  const session = process.env.REX_SESSION;
  return { effort: effort || undefined, block, session };
}

/** Connect directly while an owner is already running. The launcher is used only when startup is needed. */
export async function withCliEngine<T>(
  work: (client: Client, waitFor: (operation: EngineOperation) => Promise<void>) => Promise<T>,
): Promise<T> {
  const path = socketPath();
  const client = createClient({ connect: socketTransport(path) });
  const deadline = performance.now() + CONNECT_MS;
  let launcher: ChildProcess | undefined;
  let launchError: Error | undefined;
  const waiting = performance.now();
  function startOwner() {
    launcher = bootstrap();
    launcher.once("error", error => { launchError = error; });
  }
  async function waitFor(operation: EngineOperation) {
    while (!client.ready(operation)) {
      if (launchError) throw launchError;
      if (performance.now() >= deadline) {
        throw new EngineError("unavailable_before_dispatch", "Start or update the Effort engine and try again.");
      }
      if (ownedSocket(path)) client.start();
      if (!launcher && client.connectionState() === "disconnected" && performance.now() - waiting >= 1000) startOwner();
      await delay(25);
    }
  }
  try {
    if (!ownedSocket(path)) startOwner();
    else client.start();
    await waitFor("caller.resolve");
    return await work(client, waitFor);
  } finally {
    client.stop();
    launcher?.stdin?.destroy();
    launcher?.kill();
  }
}
