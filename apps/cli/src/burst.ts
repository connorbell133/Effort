import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { BurstCliOptions, Client, EngineOperation, EngineParams, EngineResult } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

const overrides = ["agent", "model", "level", "until", "branch", "replace", "move_to", "fork", "as",
  "shared", "holds", "from_last_commit", "ask_writer"];

const callerEnvironment = [
  "CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "OPENCODE_DISABLE_CLAUDE_CODE", "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS",
  "GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS",
  "GIT_SSH", "GIT_SSH_COMMAND",
];

export function usesCallerBurst(args: Record<string, unknown>, env = process.env): boolean {
  if (env.REX_EFFORT_DIRECT_BURST === "1" || env.REX_EFFORT_DIRECT_ENGINE === "1") return true;
  // Deferred creation records a queue entry. The owner resolves its checkout and skills when it starts.
  if (args.after && !args.check) return false;
  // Use the orchestrator's environment unless the caller explicitly selects a harness or skills.
  if (args.from_orchestrator && !args.agent && !(Array.isArray(args.skill) && args.skill.length)
    && !(Array.isArray(args.without_skill) && args.without_skill.length)) return false;
  return callerEnvironment.some(key => env[key] !== undefined);
}

function callerPlacement(args: Record<string, unknown>): { dir?: string; repo?: string } | undefined {
  if (!args.check || args.after || args.from_orchestrator || [args.dir, args.repo, args.in].filter(Boolean).length !== 1) return;
  if ([args.profile, args.name, args.base, args.parent].some(value => typeof value === "string" && /^--?[^0-9\s]\S*$/.test(value))) return;
  if ([args.skill, args.without_skill].some(values => Array.isArray(values) && values.some(value =>
    typeof value !== "string" || !value.trim() || value.length > 1024))) return;

  const path = args.in || args.dir || args.repo;
  if (typeof path !== "string" || !path) return;
  const absolute = resolve(path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);
  if (args.in) {
    // --in also accepts a block name. The public request can carry a directory, so only use a path that resolves here.
    try { if (!statSync(absolute, { throwIfNoEntry: false })?.isDirectory()) return; }
    catch { return; }
  }
  return args.repo ? { repo: absolute } : { dir: absolute };
}

export function supportsBurst(args: Record<string, unknown>): boolean {
  if (!(args.check || args.prompt) || !args.approved) return false;
  // Only the explicit directory preflight can omit a brief. Creation needs the actual brief input.
  const explicit = callerPlacement(args);
  if ((args.brief || args.in) && !explicit) return false;
  return !!(args.after || args.from_orchestrator || explicit)
    && !process.env.REX_BLOCK
    && !(args.after && (args.from_orchestrator || args.repo || args.dir || (args.base && args.base !== "HEAD")))
    && !overrides.some(key => args[key]) && !(Array.isArray(args.owns) && args.owns.length);
}

export async function runBurst(
  shell: ShellInvocation, args: Record<string, unknown>, client: Client, effort: string,
): Promise<boolean> {
  const { profile, name, dir, repo, base, parent, after, skill, without_skill, prompt } = args;
  const placement = callerPlacement(args);
  if (args.check && !placement && (args.in || (!after && !args.from_orchestrator))) return false;
  const params = { effort, profile, name, dir, repo, base: after ? undefined : base, parent, after,
    skills: skill, without: without_skill, ...placement } as EngineParams<"burst.check">;

  if (args.check) {
    const result = await shell.withInterruption(signal => client.requestEngine("burst.check", params, signal));
    shell.write({ kind: "json", value: result });
    return true;
  }

  const requestId = randomUUID();
  const task = prompt as string;
  let result: EngineResult<"burst.create">;
  try {
    result = await shell.withInterruption(signal => client.requestEngine("burst.create", { ...params, task, requestId }, signal));
  } catch (error) {
    if (!(error as { afterDispatch?: boolean })?.afterDispatch) throw error;
    throw Error((error instanceof Error ? error.message : String(error)) + ". Burst request " + requestId + ".", { cause: error });
  }
  renderBurst(shell, result, effort, requestId);
  return true;
}

function renderBurst(shell: ShellInvocation, result: EngineResult<"burst.create">, effort: string, requestId: string) {
  if (!result || result.requestId !== requestId || result.effort !== effort)
    throw Error("The host returned no matching launch receipt. Burst request " + requestId + ".");
  if ("message" in result) throw Error(result.message + " Request " + requestId + ".");
  const present = (value: unknown) => typeof value === "string" && value.length > 0;
  const valid = result.phase === "started" ? present(result.block) && present(result.label)
    : (result.phase === "starting" || result.phase === "queued") &&
      present(result.queueId) && present(result.after) && present(result.afterName);
  if (!valid || !present(result.name))
    throw Error("The host returned an invalid launch receipt. Burst request " + requestId + ".");
  const text = result.phase === "started" ? result.label
    : result.phase === "starting" ? "starting " + result.name + ": " + result.afterName + " is already accepted"
    : "queued " + result.name + " after " + result.afterName + ": it starts in its checkout once rex-effort accept " + result.afterName;
  shell.write({ kind: "text", text });
}

const richFlags = [
  "profile", "name", "repo", "dir", "in", "branch", "base", "replace", "move_to", "after", "from_orchestrator",
  "approved", "as", "agent", "model", "level", "until", "shared", "skill", "without_skill", "fork", "parent",
  "holds", "owns", "from_last_commit", "ask_writer",
] as const satisfies ReadonlyArray<keyof BurstCliOptions>;

export async function runRichBurst(
  shell: ShellInvocation, args: Record<string, unknown>, client: Client,
  waitFor: (operation: EngineOperation) => Promise<void>, signal: AbortSignal, env = process.env,
) {
  const check = !!args.check;
  const op = check ? "burst.cli.check" : "burst.cli.create";
  const scope = await client.requestEngine("burst.cli.resolve", {
    effort: shell.effort || undefined, block: env.REX_BLOCK, session: env.REX_SESSION, check,
  }, signal);
  if (!scope || typeof scope.effort !== "string" || !["effort", "session", "global", "standing"].includes(scope.mode)
    || (scope.block && scope.block !== env.REX_BLOCK)) throw Error("The owner did not confirm the burst's effort and caller.");
  await waitFor(op);
  const cwd = process.cwd();
  const options: BurstCliOptions = Object.fromEntries(richFlags.map(flag => [flag, args[flag]]));
  const { effort, mode, block } = scope;
  const params = { effort, mode, block, cwd, options } satisfies EngineParams<"burst.cli.check">;
  if (check) {
    const result = await client.requestEngine("burst.cli.check", params, signal);
    shell.write({ kind: "json", value: result });
    return;
  }
  const source = args.brief;
  const brief: EngineParams<"burst.cli.create">["brief"] = source === "-" ? { source: "stdin", text: shell.stdin() }
    : typeof source === "string" && source ? {
      source: "file",
      text: readFileSync(resolve(cwd, source === "~" ? homedir() : source.startsWith("~/") ? join(homedir(), source.slice(2)) : source), "utf8"),
    } : undefined;
  signal.throwIfAborted();
  const requestId = randomUUID();
  let result: EngineResult<"burst.cli.create">;
  try {
    result = await client.requestEngine("burst.cli.create", { ...params,
      requestId, task: typeof args.prompt === "string" ? args.prompt : "", brief, by: env.REX_EFFORT_BY,
    }, signal, { onProgress: ({ kind, text }) => shell.write(kind === "progress" ? { kind: "text", text } : { kind: "progress", text }) });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "cancelled_before_dispatch") signal.throwIfAborted();
    if (!(error as { afterDispatch?: boolean })?.afterDispatch) throw error;
    throw Error((error instanceof Error ? error.message : String(error)) + ". Burst request " + requestId + ".", { cause: error });
  }
  renderBurst(shell, result, effort, requestId);
}
