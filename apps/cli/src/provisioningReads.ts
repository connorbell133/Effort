import type { Client, LocalProjectSelection, ProjectGitSetup } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

type Options = Record<string, unknown>;
type ProvisioningRead =
  | { op: "project.inspect" | "project.provider"; params: LocalProjectSelection }
  | { op: "project.git"; params: Omit<ProjectGitSetup, "expectedProject"> & { expectedProject?: never } };

/** Select only invocations whose caller scope and reply can be represented by v1. */
export function provisioningRead(
  shell: Pick<ShellInvocation, "command" | "effort">,
  options: Options,
  env: NodeJS.ProcessEnv = process.env,
): ProvisioningRead | undefined {
  if (shell.command !== "project-lead" || options.host !== "local" || options.initialize_git) return;
  if (env.REX_BLOCK || env.REX_SESSION || env.REX_EFFORT_DIRECT_ENGINE === "1") return;
  if (Object.keys(env).some(key => /^(?:GH_|GITHUB_|GIT_|SSH_|XDG_CONFIG_HOME$)/.test(key))) return;

  const { effort } = shell;
  const named = /^[^/\\\-\0][^/\\\0]*$/.test(effort) && !effort.endsWith(".json") && !/^(?:session|block):/.test(effort);
  if (options.git_state) {
    if (options.repo !== undefined || !named) return;
    return { op: "project.git", params: { host: "local", effort } };
  }

  const op = options.inspect ? "project.inspect" : options.provider ? "project.provider" : undefined;
  if (!op) return;
  if (options.repo === undefined) return named ? { op, params: { host: "local", effort } } : undefined;
  // The original --repo --json error includes structured folder details that the v1 rejection omits.
  if (!effort && !options.json && typeof options.repo === "string" && options.repo.startsWith("/") && !options.repo.includes("\0"))
    return { op, params: { host: "local", checkout: options.repo } };
}

export async function runProvisioningRead(
  request: ProvisioningRead,
  shell: Pick<ShellInvocation, "write">,
  client: Pick<Client, "requestEngine">,
  signal?: AbortSignal,
): Promise<void> {
  const result = await client.requestEngine(request.op, request.params, signal);
  shell.write({ kind: "json", value: result });
}
