import type { BurstCliSelection, EngineParams } from "../shared/engineProtocol.ts";
import { loadBurst } from "./burst.ts";
import { defaults, loadConfig, rawBlocks, effortSessionId, type Bag } from "./core.ts";

const globalConfig = () => ({ ...structuredClone(defaults), session: "", name: "" });

/** Select the invoking session explicitly. The daemon's own Rex context is unrelated. */
export function selectBurstScope({ effort, block, session, check }: EngineParams<"burst.cli.resolve">): BurstCliSelection {
  const spec = effort || block || session;
  const cfg: Bag = spec ? loadConfig(spec, { allowPath: false }) : globalConfig();
  if (cfg._path || effort) {
    const sid = block ? effortSessionId(cfg) : undefined;
    const inEffort = sid && rawBlocks(sid, cfg).some(row => row.id === block);
    return { effort: cfg.name, mode: cfg._path ? "effort" : "session", block: inEffort ? block : undefined };
  }
  return check ? { effort: "global", mode: "global" }
    : { effort: standingName(), mode: "standing" };
}

export const standingName = (): string => loadBurst(globalConfig(), undefined, { initialize: false }).standing.session;

export function loadBurstScope({ effort, mode }: BurstCliSelection): Bag {
  if (mode === "global") return globalConfig();
  const cfg = loadConfig(effort, { allowPath: false });
  if ((mode === "effort" && !cfg._path) || cfg.name !== effort)
    throw Error("The selected effort changed. Select it again before launching.");
  return cfg;
}

export async function runWorkflowOperation(op: string, params: EngineParams<"burst.cli.resolve">) {
  if (op !== "burst.cli.resolve") throw Error("Unknown burst selection operation");
  return selectBurstScope(params);
}
