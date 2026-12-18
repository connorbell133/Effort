import { connectionOwner } from "./connectionOwner.ts";
import { homedir } from "node:os";
import type { EngineParams, EngineRequest } from "../shared/engineProtocol.ts";
import { claudeCommands, codexCommands } from "../adapters/commands.ts";
import { loadBurst, settings } from "./burst.ts";
import { loadConfig, sessions, type Bag } from "./core.ts";
import { withProjectResolution } from "./projectConfig.ts";

/** Whether the default harness can see the Effort skills. Setup reads this from the owner on the same machine. */
export async function setupSkills(kind: "claude" | "codex"): Promise<boolean> {
  const home = homedir();
  if (kind === "codex") return (await codexCommands(home)).some(command => command.name === "rex-effort");
  const config = loadBurst({}, undefined, { initialize: false });
  const plugin: unknown = config.profiles?.[config.default]?.plugin;
  const commands = await claudeCommands({ home, cwd: "", pluginDirs: typeof plugin === "string" && plugin ? [plugin] : [] });
  return commands.some(command => command.name === "re:effort-status");
}

/** Doctor's findings for one configured effort. Settings problems still report when Rex is unavailable. */
export function effortDiagnosis(effort: string): Promise<{ session: string; problems: string[] }> {
  return withProjectResolution(async () => {
    const cfg = loadConfig(effort, { allowPath: false });
    if (!cfg._path) throw Error("Select a configured effort.");
    const { doctor } = await import("./model.ts");
    let live: Bag[];
    try {
      live = sessions();
    } catch {
      const problems = settings(cfg, { initialize: false }).filter(row => row.problem)
        .map(row => `setting ${row.key}: ${row.problem}`);
      return { session: cfg.session, problems: [...problems, "Rex session status is unavailable."] };
    }
    return { session: cfg.session, problems: doctor(cfg, live) };
  });
}

type LocalOperation = "setup.skills" | "effort.diagnosis" | "hosts.routes.set" | "hosts.connections.edit";

/** The owner runs these in a workflow worker: they read harness files, call Rex or take the settings lock. */
export async function runWorkflowOperation(op: LocalOperation, params: EngineParams<LocalOperation>) {
  const request = { op, params } as Extract<EngineRequest, { op: LocalOperation }>;
  switch (request.op) {
    case "setup.skills": return setupSkills(request.params.kind);
    case "effort.diagnosis": return effortDiagnosis(request.params.effort);
    case "hosts.connections.edit": return connectionOwner().edit(request.params);
    case "hosts.routes.set": {
      // The whole list replaces the saved connections, so a repeat with the same list leaves the same result.
      const hosts = Object.fromEntries(request.params.routes.map(({ name, url }) => [name, url]));
      return (await import("./routingSettings.ts")).writeRoutingHosts(hosts);
    }
  }
}
