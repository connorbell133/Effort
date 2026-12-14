import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { effortArgs } from "../../../../engine/node/src/adapters/args.ts";
import { engineResources } from "../../../../engine/node/src/engine/core.ts";
import type { CheckoutIdentity } from "../../../../engine/node/src/shared/advancedWorkflow.ts";
import { availableActions, checkoutActionArgs } from "../../../../engine/node/src/shared/checkoutActions.ts";
import type { EngineResult } from "../../../../engine/node/src/shared/engineProtocol.ts";
import type { SkillCheck, SwitchTarget } from "../../../../engine/node/src/shared/effort.ts";
import { cli } from "./cli.ts";
import { switchArgs } from "./switchHarness.ts";

/** The installed CLI's compatibility commands can differ from those on the connected engine. */
export async function legacyCheckoutActions(): Promise<string[]> {
  try {
    return availableActions(Object.keys(JSON.parse(await readFile(join(engineResources, "src/engine/commands.json"), "utf8"))));
  } catch {
    return [];
  }
}

/** Call only before dispatch. Revalidate the same checkout against the current Board. */
export async function legacyCheckout(
  effort: string, action: string, path: string, name: string | undefined, expected: CheckoutIdentity | undefined,
  board: () => Promise<EngineResult<"board">>,
): Promise<string> {
  const available = await legacyCheckoutActions();
  if (!available.includes(action)) throw new Error(`${action}: not a checkout command this rex-effort has`);
  const home = await board();
  const args = checkoutActionArgs(action, path, home.checkouts ?? [], available, name, expected);
  return (await cli("rex-effort", ...effortArgs(effort, ...args))).trim();
}

export async function legacySwitchCheck(effort: string, block: string, agent: string, model: string, targets: SwitchTarget[]): Promise<SkillCheck> {
  return JSON.parse(await cli("rex-effort", ...switchArgs(effort, block, agent, model, targets, undefined, true)));
}

export async function legacySwitchHarness(effort: string, block: string, agent: string, model: string, targets: SwitchTarget[], without?: string[]): Promise<string> {
  const text = await cli("rex-effort", ...switchArgs(effort, block, agent, model, targets, without));
  return text.trim().split("\n").at(-1)!;
}
