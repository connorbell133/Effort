import { assertSkillList, effortArgs, listedModel, readyTarget, skillFlags } from "../../../../engine/node/src/adapters/args.ts";
import type { SwitchOperation } from "../../../../engine/node/src/shared/advancedWorkflow.ts";
import type { Block, Found, SettingRow, SwitchTarget } from "../../../../engine/node/src/shared/effort.ts";
import { agentsFrom, executable, takesProfileModel } from "../../../../engine/node/src/shared/harnessSettings.ts";
import { checkEffort } from "../../../../engine/node/src/adapters/effortPaths.ts";
import { harnessFor } from "../../../../engine/node/src/adapters/harness/index.ts";

type AgentBlock = Pick<Block, "id" | "role" | "harness" | "cwd">;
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

export const switchTargets = (block: AgentBlock, rows: SettingRow[], which: Which, home: string) =>
  harnessTargets(rows, which, home, block.cwd, block.harness);

type Which = (cmds: string[]) => Promise<Record<string, Found>>;

/** One ready, model-capable configured harness per kind (but `skip`'s), with the models it lists in `cwd`. */
export async function harnessTargets(rows: SettingRow[], which: Which, home: string, cwd: string | null, skip: string | null): Promise<SwitchTarget[]> {
  const candidates = agentsFrom(rows).flatMap((a) => {
    const kind = a.fields.kind?.value;
    const models = harnessFor(kind)?.models;
    const exe = executable(a.fields.cmd?.value);
    return kind !== skip && models && exe && takesProfileModel(a) ? [{ agent: a.name, kind, exe, models }] : [];
  });
  const found = await which([...new Set(candidates.map(c => c.exe))]);
  const targets: SwitchTarget[] = [];
  for (const { agent, kind, exe, models } of candidates) {
    if (!found[exe]?.path || found[exe]?.version == null || targets.some(t => t.kind === kind)) continue;
    const list = await models({ home, cwd: cwd ?? home, args: "" }, null, null);
    if (list.models.length) targets.push({ agent, kind: list.harness, models: list.models, efforts: list.efforts });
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
