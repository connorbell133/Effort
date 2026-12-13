import type { EngineParams } from "../shared/engineProtocol.ts";
import { profiles, settings } from "./burst.ts";
import { defaults, loadConfig } from "./core.ts";
import { projectConfig } from "./projectConfig.ts";
import { readNotes } from "./localCommands.ts";

type ConfigRead = "profiles" | "settings" | "settings.global" | "project.config" | "notes";

/** These dashboard reads resolve current files without creating a user settings file. */
export function runWorkflowOperation(op: ConfigRead, params: EngineParams<ConfigRead>) {
  if (op === "settings.global") return settings({ ...defaults, name: "", session: "" }, { initialize: false });
  if (!("effort" in params) || typeof params.effort !== "string") throw Error("An effort name is required.");
  const cfg = loadConfig(params.effort, { allowPath: false });
  switch (op) {
    case "profiles": return profiles(cfg, { initialize: false });
    case "settings": return settings(cfg, { initialize: false });
    case "project.config": return projectConfig(cfg);
    case "notes": return readNotes(cfg);
  }
}
