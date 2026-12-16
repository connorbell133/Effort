import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { engineExecutable } from "./engineExecutable.ts";
import type { CommandAdapter, ShellInvocation } from "./run.ts";

type Diagnosis = { session: string; problems: string[]; repaired?: string | null };
const execute = promisify(execFile);
const incompatible = () => Object.assign(
  Error("The installed Effort engine does not support local diagnosis. Reinstall Effort."),
  { exitCode: 78 },
);

async function diagnose(effort: string, repair: boolean, signal: AbortSignal): Promise<Diagnosis> {
  let stdout: string;
  try {
    const entry = engineExecutable();
    // The checkout wrapper is JavaScript, even when the caller's PATH has no node.
    // The independently installed executable must still be resolved and run as supplied.
    const source = isAbsolute(entry);
    const args = ["doctor", effort, ...(repair ? ["--repair"] : [])];
    if (source) args.unshift(entry);
    ({ stdout } = await execute(source ? process.execPath : entry, args, {
      encoding: "utf8", maxBuffer: 4 << 20, signal,
    }));
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    const failure = error as { code?: unknown; message: string; stderr?: string };
    const problem = failure.stderr?.trimEnd() || failure.message;
    if (/^Unknown engine command: doctor\b/.test(problem)) throw incompatible();
    // An engine from before --repair answers with its old usage line.
    if (repair && /Usage: rex-effort-engine doctor EFFORT\s*$/.test(problem)) throw incompatible();
    if (failure.code === "ENOENT")
      throw Error("Install rex-effort-engine on PATH before running doctor.", { cause: error });
    throw Object.assign(Error(problem), { exitCode: typeof failure.code === "number" ? failure.code : 1 });
  }
  try {
    const result = JSON.parse(stdout);
    if (typeof result?.session === "string" && Array.isArray(result.problems) &&
        result.problems.every((line: unknown) => typeof line === "string") &&
        (!repair || result.repaired === null || typeof result.repaired === "string")) return result;
  } catch { /* An incompatible executable can print something other than JSON. */ }
  throw incompatible();
}

export async function withOfflineDoctor(request: ShellInvocation, next: CommandAdapter): Promise<number | void> {
  if (request.command !== "doctor") return next(request);
  const options = request.options();
  if (!options) return;
  const repair = !!options.repair;
  const { session, problems, repaired } = await request.withInterruption(signal => diagnose(request.effort, repair, signal));
  if (options.json) return request.write({ kind: "json", value: repair ? { repaired: repaired ?? null, problems } : { problems } });
  const report = repair ? [repaired ?? session + ": its state file is readable; nothing to repair"] : [];
  request.write({ kind: "text", text: [...report, ...problems].join("\n") || session + ": nothing broken" });
  if (problems.length) return 1;
}
