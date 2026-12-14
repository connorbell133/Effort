import { randomUUID } from "node:crypto";
import type { BurstRequest, SkillCheck } from "@effort/ui/bridge";
import type { legacyWorkflow as runLegacyWorkflow } from "./cli.ts";
import { assertSkillList, effortArg } from "./desktopArguments.ts";
import { checkDependentPlacement, validOperationId } from "./requestPolicy.ts";
import type * as rex from "./rexConnection.ts";

type BurstDependencies = Pick<typeof rex, "viaServe" | "launchViaServe" | "changed" | "burstChanged"> & {
  legacyWorkflow: typeof runLegacyWorkflow;
};

export function createBurstActions({ viaServe, launchViaServe, changed, burstChanged, legacyWorkflow }: BurstDependencies) {
  return {
    burstCheck: async (effort: string, req: Omit<BurstRequest, "task">): Promise<SkillCheck> => {
      const name = effortArg(effort);
      const options = req ?? {};
      checkDependentPlacement(options);
      const { profile, repo, dir, base, name: burstName, parent, after, skills, without } = options;
      assertSkillList(skills);
      assertSkillList(without);
      const params = { effort: name, profile, repo, dir, base, name: burstName, parent, after, skills, without };
      return viaServe("burst.check", params, () => legacyWorkflow("burst.check", params), "compatibility");
    },
    operationLookup: async (effort: string, requestId: string) => {
      const target = effortArg(effort);
      if (!validOperationId(requestId)) throw Error("Invalid operation request ID.");
      const params = { effort: target, requestId };
      return viaServe("operation.lookup", params, () => legacyWorkflow("operation.lookup", params), "compatibility");
    },
    burst: async (effort: string, req: BurstRequest) => {
      const target = effortArg(effort);
      checkDependentPlacement(req);
      const { profile, repo, dir, base, name, parent, after, skills, without, task, requestId = randomUUID() } = req;
      assertSkillList(skills);
      assertSkillList(without);
      if (!validOperationId(requestId)) throw Error("Invalid burst request ID.");
      const params = { effort: target, profile, repo, dir, base, name, parent, after, skills, without, task, requestId };
      let usedInstalledEngine = false;
      const result = await launchViaServe(params, () => {
        usedInstalledEngine = true;
        return legacyWorkflow("burst.create", params, 125_000);
      });
      if (usedInstalledEngine) changed({ effort: target });
      else burstChanged(target, result);
      return result;
    },
  };
}
