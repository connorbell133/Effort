import { spawn } from "node:child_process";
import { once } from "node:events";
import { isAbsolute } from "node:path";
import { engineExecutable } from "./engineExecutable.ts";
import type { ShellInvocation } from "./run.ts";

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
      throw Error("Install rex-effort-engine on PATH or start the Effort engine before running this command.", { cause: error });
    } finally {
      signal.removeEventListener("abort", stop);
    }
  });
}

export const privateEffortArgs = ({ effort, raw }: Pick<ShellInvocation, "effort" | "raw">) =>
  effort ? ["--effort", effort, ...raw] : raw;
