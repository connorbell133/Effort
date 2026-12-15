import { resolve, join } from "node:path";
import type { EngineParams } from "../shared/engineProtocol.ts";
import { profiles, settings } from "./burst.ts";
import { defaults, effortHome, loadConfig, loadState, rawBlocks, sessions, successor, type Bag } from "./core.ts";
import { projectConfig } from "./projectConfig.ts";
import { readNotes } from "./localCommands.ts";

type ConfigRead = "caller.resolve" | "profiles" | "settings" | "settings.global" | "project.config" | "notes";

/** These dashboard reads resolve current files without creating a user settings file. */
export function runWorkflowOperation(op: ConfigRead, params: EngineParams<ConfigRead>) {
  if (op === "caller.resolve") return resolveCaller(params as EngineParams<"caller.resolve">);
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

/** Resolve a terminal caller without inheriting another client's process environment. */
export function resolveCaller({ effort, block, session }: EngineParams<"caller.resolve">) {
  const selected = effort ?? block ?? session;
  if (!selected) throw Error("not in a Rex session; name one with -e");
  const cfg = loadConfig(selected, { allowPath: false });
  if (!cfg._path || resolve(cfg._path) !== resolve(join(effortHome, "efforts", cfg.name + ".json"))) return null;
  return callerForConfig(cfg, block);
}

export function callerForConfig(cfg: Bag, block?: string) {
  const current = block && successor(loadState(cfg), block);
  const live = current && sessions().find(item => item.label === cfg.session || item.session_id === cfg.session);
  const inEffort = live && rawBlocks(live.session_id, cfg).some(row => row.id === current);
  return { effort: cfg.name as string, ...(inEffort ? { block: current } : {}) };
}
