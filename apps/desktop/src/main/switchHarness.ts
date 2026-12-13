import { assertSkillList, effortArgs, listedModel, readyTarget, skillFlags } from "../../../../engine/node/src/adapters/args.ts";
import type { SwitchOperation } from "../../../../engine/node/src/shared/advancedWorkflow.ts";
import type { Block, Found, HarnessKind, SettingRow, SwitchTarget } from "@effort/ui/bridge";
import { agentsFrom, executable, takesProfileModel } from "../../../../engine/node/src/shared/harnessSettings.ts";
import { checkEffort } from "../../../../engine/node/src/adapters/effortPaths.ts";

type AgentBlock = Pick<Block, "id" | "role" | "harness">;
const BLOCK_ID = /^block:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export async function switchBlock(
  effort: unknown, id: unknown, board: (name: string) => Promise<{ name: string; blocks: readonly AgentBlock[] }>,
): Promise<AgentBlock> {
  const name = checkEffort(effort);
  if (typeof id !== "string" || !BLOCK_ID.test(id)) throw new Error("switch: a full block id is required");
  const home = await board(name);
  const block = home.name === name && home.blocks.find(b => b.id === id);
  if (!block || !["agent", "orchestrator", "recorder"].includes(block.role)) throw new Error("switch: no live agent with this id in this effort");
  return block;
}

type Which = (cmds: string[]) => Promise<Record<string, Found>>;
type Catalog = (kind: HarnessKind) => Promise<Pick<SwitchTarget, "models" | "efforts">>;

export const switchTargets = (block: AgentBlock, rows: SettingRow[], which: Which, catalog: Catalog) =>
  harnessTargets(rows, which, catalog, block.harness);

/** One installed, model-capable configured harness per kind, excluding the running kind. */
export async function harnessTargets(rows: SettingRow[], which: Which, catalog: Catalog, skip: string | null): Promise<SwitchTarget[]> {
  const candidates: { agent: string; kind: HarnessKind; exe: string }[] = [];
  for (const agent of agentsFrom(rows)) {
    const kind = agent.fields.kind?.value;
    const exe = executable(agent.fields.cmd?.value);
    if (kind === skip || !exe || !takesProfileModel(agent)) continue;
    if (kind === "claude" || kind === "codex" || kind === "opencode") candidates.push({ agent: agent.name, kind, exe });
  }
  // Aliases of one kind share a host catalog. A kind without models never needs an executable probe.
  const catalogs = new Map(await Promise.all([...new Set(candidates.map(c => c.kind))]
    .map(async kind => [kind, await catalog(kind)] as const)));
  const ready = candidates.filter(c => catalogs.get(c.kind)?.models.length);
  const found = await which([...new Set(ready.map(c => c.exe))]);
  const targets: SwitchTarget[] = [];
  for (const { agent, kind, exe } of ready) {
    if (!found[exe]?.path || found[exe]?.version == null || targets.some(t => t.kind === kind)) continue;
    const { models, efforts } = catalogs.get(kind)!;
    targets.push({ agent, kind, models, efforts });
  }
  return targets;
}

/** check: `switch --check`, which starts nothing. without: skills left out for this switch only. */
export function switchRequest(effort: string, id: string, agent: unknown, model: unknown, targets: readonly SwitchTarget[], without?: unknown): SwitchOperation {
  const target = readyTarget(agent, targets);
  const modelId = listedModel(target, model);
  assertSkillList(without);
  return { effort: checkEffort(effort), target: id, agent: target.agent, model: modelId, without, exact: true };
}

export function switchArgs(effort: string, id: string, agent: unknown, model: unknown, targets: readonly SwitchTarget[], without?: unknown, check = false): string[] {
  const request = switchRequest(effort, id, agent, model, targets, without);
  return effortArgs(request.effort, "switch", "--agent", request.agent, "--model", request.model!, ...skillFlags("--without-skill", request.without), ...(check ? ["--check"] : []), "--", request.target);
}
