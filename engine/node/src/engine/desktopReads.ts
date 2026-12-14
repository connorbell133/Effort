import { archivedScreen } from "../adapters/transcriptHistory.ts";
import { ENGINE_PROTOCOL_VERSION, engineRecord, validateEngineRequest } from "../shared/engineProtocol.ts";
import { loadConfig, stateDir } from "./core.ts";

/** Compatibility reads use the same scope and validators as the live owner. */
export async function desktopRead([op, json, ...extra]: string[]) {
  if (!json || extra.length) throw Error("Expected a desktop read operation and its parameters.");
  const params: unknown = JSON.parse(json);
  if (op === "setup.skills") {
    if (!engineRecord(params) || Object.keys(params).length !== 1 || params.kind !== "claude" && params.kind !== "codex")
      throw Error("Expected a supported setup harness.");
    const [{ claudeCommands, codexCommands }, { homedir }] =
      await Promise.all([import("../adapters/commands.ts"), import("node:os")]);
    const home = homedir();
    if (params.kind === "codex") return (await codexCommands(home)).some(command => command.name === "rex-effort");
    const { loadBurst } = await import("./burst.ts");
    const config = loadBurst({}, undefined, { initialize: false });
    const plugin: unknown = config.profiles?.[config.default]?.plugin;
    const commands = await claudeCommands({ home, cwd: "", pluginDirs: typeof plugin === "string" && plugin ? [plugin] : [] });
    return commands.some(command => command.name === "re:effort-status");
  }
  if (op === "diagnosis") {
    const request = validateEngineRequest({ version: ENGINE_PROTOCOL_VERSION, id: 1, op: "board", params });
    if (request.op === "board") return (await import("./repairCommands.ts")).installedDiagnosis(request.params.effort);
  }
  const request = validateEngineRequest({ version: ENGINE_PROTOCOL_VERSION, id: 1, op, params });
  switch (request.op) {
    case "portfolio": return (await import("./model.ts")).portfolio();
    case "board": return (await import("./model.ts")).board(loadConfig(request.params.effort, { allowPath: false }));
    case "handoff": return (await import("./model.ts")).handoff(loadConfig(request.params.effort, { allowPath: false }));
    case "archived": return (await import("./upkeep.ts")).archivedForDesktop(loadConfig(request.params.effort, { allowPath: false }));
    case "settings":
    case "settings.global":
    case "profiles":
    case "project.config":
    case "notes":
      return (await import("./configReads.ts")).runWorkflowOperation(request.op, request.params);
    case "prompt.read": return (await import("./configEdits.ts")).runWorkflowOperation(request.op, request.params);
    case "archived.screen": return archivedScreen(stateDir, request.params.block);
    case "project.lead.binding": {
      const { runWorkflowOperation } = await import("./provisioningOperations.ts");
      return runWorkflowOperation(request.op, request.params);
    }
    default: throw Error("Expected a supported desktop read.");
  }
}
