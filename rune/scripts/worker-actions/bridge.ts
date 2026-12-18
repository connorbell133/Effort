// Local platform helper for Rune, using the same owner SDK and Rex layout action as the desktop.
// The caller supplies its existing local owner relay command; this helper only connects to it.
import { spawn } from "node:child_process";
import { sdkRelay } from "../../../apps/desktop/src/main/sdkRelay.ts";
import { cli } from "../../../apps/desktop/src/main/cli.ts";
import { openWorkerInRex, type BoardIdentity } from "./open-in-rex.ts";

// Native installed launchers include --engine-relay ahead of the existing owner command.
export function ownerCommand(value: string | undefined): string[] {
  const args = value ? JSON.parse(value) : null;
  if (!Array.isArray(args) || !args.every(arg => typeof arg === "string" && arg.length && !arg.includes("\0"))
    || args.length < 3 || args.at(-2) !== "serve" || args.at(-1) !== "--connect") {
    throw Error("An existing local Effort owner relay is required.");
  }
  return [...args.slice(0, -1), "--connect-only"];
}

export async function readLocalBoard(effort: string, argv: string[]): Promise<BoardIdentity> {
  const [executable, ...args] = argv;
  const owner = Promise.withResolvers<void>();
  const client = sdkRelay.connect({ start: () => spawn(executable, args, { stdio: ["pipe", "pipe", "inherit"] }) });
  const timeout = setTimeout(() => owner.reject(Error("Effort owner connection timed out.")), 6000);
  const unsubscribe = client.subscribe({ onConnectionState(state) { if (state === "ready") owner.resolve(); } });
  client.start();
  try {
    await owner.promise;
    return await client.requestEngine("board", { effort }, AbortSignal.timeout(6000));
  } finally {
    clearTimeout(timeout);
    unsubscribe();
    client.stop();
  }
}

export async function invoke(argv: string[], owner: string | undefined, run = cli, read = readLocalBoard) {
  if (argv.length !== 3) throw Error("Open in Rex requires the exact host, effort and block.");
  const [host, effort, block] = argv;
  await openWorkerInRex({ host, effort, block }, selected => read(selected, ownerCommand(owner)), run);
}
