import { randomUUID } from "node:crypto";
import type { Client, EngineParams, EngineResult } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

const overrides = ["agent", "model", "level", "until", "branch", "brief", "replace", "move_to", "fork", "as", "in",
  "shared", "holds", "from_last_commit", "ask_writer"];

export function supportsBurst(args: Record<string, unknown>): boolean {
  return !!(args.check || args.prompt) && !!args.approved && !!(args.after || args.from_orchestrator)
    && !process.env.REX_BLOCK && process.env.REX_EFFORT_DIRECT_BURST !== "1" && process.env.REX_EFFORT_DIRECT_ENGINE !== "1"
    && !(args.after && (args.from_orchestrator || args.repo || args.dir || (args.base && args.base !== "HEAD")))
    && !overrides.some(key => args[key]) && !(Array.isArray(args.owns) && args.owns.length);
}

export async function runBurst(
  shell: ShellInvocation, args: Record<string, unknown>, client: Client, effort: string,
): Promise<boolean> {
  const { canUseLegacyPath } = await import("@effort/client-ts");
  const { profile, name, dir, repo, base, parent, after, skill, without_skill, prompt } = args;
  const params = { effort, profile, name, dir, repo, base: after ? undefined : base, parent, after,
    skills: skill, without: without_skill } as EngineParams<"burst.check">;

  if (args.check) {
    try {
      const result = await shell.withInterruption(signal => client.requestEngine("burst.check", params, signal));
      shell.write({ kind: "json", value: result });
      return true;
    } catch (error) {
      if (canUseLegacyPath(error)) return false;
      throw error;
    }
  }

  const requestId = randomUUID();
  const task = prompt as string;
  let result: EngineResult<"burst.create">;
  try {
    result = await shell.withInterruption(signal => client.requestEngine("burst.create", { ...params, task, requestId }, signal));
  } catch (error) {
    if (canUseLegacyPath(error)) return false;
    throw Error((error instanceof Error ? error.message : String(error)) + ". Burst request " + requestId + ".", { cause: error });
  }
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
  return true;
}
