import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { engineExecutable } from "./engineExecutable.ts";
import type { CommandAdapter, ShellInvocation } from "./run.ts";

type Diagnosis = { session: string; problems: string[] };
const execute = promisify(execFile);
const incompatible = () => Object.assign(
  Error("The installed Effort engine does not support local diagnosis. Reinstall Effort."),
  { exitCode: 78 },
);

async function diagnose(effort: string, signal: AbortSignal): Promise<Diagnosis> {
  let stdout: string;
  try {
    const entry = engineExecutable();
    // The checkout wrapper is JavaScript, even when the caller's PATH has no node.
    // The independently installed executable must still be resolved and run as supplied.
    const source = isAbsolute(entry);
    const args = ["doctor", effort];
    if (source) args.unshift(entry);
    ({ stdout } = await execute(source ? process.execPath : entry, args, {
      encoding: "utf8", maxBuffer: 4 << 20, signal,
    }));
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    const failure = error as { code?: unknown; message: string; stderr?: string };
    const problem = failure.stderr?.trimEnd() || failure.message;
    if (/^Unknown engine command: doctor\b/.test(problem)) throw incompatible();
    if (failure.code === "ENOENT")
      throw Error("Install rex-effort-engine on PATH before running doctor.", { cause: error });
    throw Object.assign(Error(problem), { exitCode: typeof failure.code === "number" ? failure.code : 1 });
  }
  try {
    const result = JSON.parse(stdout);
    if (typeof result?.session === "string" && Array.isArray(result.problems) &&
        result.problems.every((line: unknown) => typeof line === "string")) return result;
  } catch { /* An incompatible executable can print something other than JSON. */ }
  throw incompatible();
}

export async function withOfflineDoctor(request: ShellInvocation, next: CommandAdapter): Promise<number | void> {
  if (request.command !== "doctor") return next(request);
  const options = request.options();
  if (!options) return;
  const { session, problems } = await request.withInterruption(signal => diagnose(request.effort, signal));
  if (options.json) return request.write({ kind: "json", value: { problems } });
  request.write({ kind: "text", text: problems.join("\n") || session + ": nothing broken" });
  if (problems.length) return 1;
}
