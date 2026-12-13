import type { Client, EngineParams } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

const overrides = ["agent", "model", "level", "until", "branch", "brief", "replace", "move_to", "fork", "as", "in",
  "shared", "holds", "from_last_commit", "ask_writer"];

/** The host's preflight uses the orchestrator checkout, or the exact after-target checkout. */
export function supportsBurstPreflight(args: Record<string, unknown>): boolean {
  return !!args.check && !!args.approved && !!(args.after || args.from_orchestrator)
    && !process.env.REX_BLOCK && process.env.REX_EFFORT_DIRECT_BURST !== "1"
    && !(args.after && (args.from_orchestrator || args.repo || args.dir || (args.base && args.base !== "HEAD")))
    && !overrides.some(key => args[key]) && !(Array.isArray(args.owns) && args.owns.length);
}

export async function runBurstPreflight(
  shell: ShellInvocation, args: Record<string, unknown>, client: Client, effort: string,
) {
  const { profile, name, dir, repo, base, parent, after, skill, without_skill } = args;
  const params = { effort, profile, name, dir, repo, base: after ? undefined : base, parent, after,
    skills: skill, without: without_skill } as EngineParams<"burst.check">;
  const result = await shell.withInterruption(signal => client.requestEngine("burst.check", params, signal, { timeoutMs: 30_000 }));
  shell.write({ kind: "json", value: result });
}
