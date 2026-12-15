import { spawn } from "node:child_process";
import { once } from "node:events";
import { isAbsolute } from "node:path";
import { engineExecutable } from "./engineExecutable.ts";
import type { ShellInvocation } from "./run.ts";

export const installEngineMessage = "Install rex-effort-engine on PATH or start the Effort engine before running this command.";

/** Whether the private engine could not start because no engine executable was found. */
export function isMissingPrivateEngine(error: unknown): boolean {
  const code = (value: unknown) => (value as NodeJS.ErrnoException | undefined)?.code;
  return code(error) === "ENOENT" || (error instanceof Error && error.message === installEngineMessage && code(error.cause) === "ENOENT");
}

/**
 * Run the private engine for an operation the running owner refused as unsupported. When no private engine can be
 * found, the refusal is the real cause, so say the running engine lacks the operation rather than ask for an install.
 */
export async function fallBackFromRefusal<T>(refusal: unknown, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const { code, operation, ownerImplementation } = (refusal ?? {}) as {
      code?: string; operation?: string; ownerImplementation?: string | null;
    };
    if (code !== "unsupported_operation" || ownerImplementation === undefined || !isMissingPrivateEngine(error)) throw error;
    const engine = ownerImplementation ? "The running Effort engine (" + ownerImplementation + ")" : "The running Effort engine";
    throw Error(engine + " does not support " + (operation ?? "this command") +
      ". Update the Effort engine, or switch to one that supports it.", { cause: error });
  }
}

export function privateEngineInvocation(args: string[]): [entry: string, argv: string[]] {
  const entry = engineExecutable();
  return isAbsolute(entry) ? [process.execPath, [entry, ...args]] : [entry, args];
}

export function execPrivateEngine(args: string[], env = process.env) {
  if (!process.execve) throw Error("The Effort engine requires Node.js 24 on macOS or Linux.");
  const [entry, argv] = privateEngineInvocation(args);
  return isAbsolute(entry)
    ? process.execve(entry, [entry, ...argv], env)
    : process.execve("/usr/bin/env", ["env", entry, ...argv], env);
}

export async function runPrivateEngine(invocation: ShellInvocation, args: string[], env = process.env, input?: Buffer): Promise<number> {
  return invocation.withInterruption(async signal => {
    const [entry, argv] = privateEngineInvocation(args);
    const child = spawn(entry, argv, { stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"], shell: false, env });
    if (child.stdin) {
      child.stdin.on("error", () => { /* The close handler reports a child that exits before reading. */ });
      child.stdin.end(input);
    }
    const stop = () => child.kill(signal.reason?.exitCode === 130 ? "SIGINT" : "SIGTERM");
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    try {
      const [code, endedBy] = await once(child, "close");
      if (typeof code === "number") return code;
      return endedBy === "SIGINT" ? 130 : endedBy === "SIGTERM" ? 143 : 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      throw Error(installEngineMessage, { cause: error });
    } finally {
      signal.removeEventListener("abort", stop);
    }
  });
}

export const privateEffortArgs = ({ effort, raw }: Pick<ShellInvocation, "effort" | "raw">) =>
  effort ? ["--effort", effort, ...raw] : raw;
