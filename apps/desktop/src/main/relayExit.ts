import type { ChildProcess } from "node:child_process";

/**
 * The relay's exit code for a stuck engine: a process that holds the engine lock, never listens and could not be
 * stopped, or an engine that accepts connections and never answers.
 */
export const STUCK_OWNER_EXIT = 75;
/** The relay's exit code when an older rex-effort service owns the socket. */
export const FOREIGN_OWNER_EXIT = 78;

/**
 * Forward the relay's stderr to ours, as when it was inherited, and report how it exited with the last line it
 * wrote: the engine's own explanation of why it could not start.
 */
export function watchRelayExit(child: ChildProcess, exited: (code: number | null, lastLine: string) => void,
  forward: (chunk: Buffer) => void = chunk => process.stderr.write(chunk)) {
  let tail = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    forward(chunk);
    tail = (tail + chunk.toString("utf8")).slice(-4096);
  });
  child.stderr?.on("error", () => {});
  child.once("close", code => exited(code, tail.trim().split("\n").at(-1)?.trim() ?? ""));
}

const fallback = "The Effort engine cannot start because an earlier engine process still holds its lock without answering. "
  + "Quit that rex-effort-engine process (Activity Monitor) and try again.";
/** The message the app shows while no engine can start for that reason. */
export const stuckOwnerMessage = (lastLine: string) => (/^The Effort engine cannot start/.test(lastLine) ? lastLine : fallback);
