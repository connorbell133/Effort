import { randomUUID } from "node:crypto";
import { managedLaunches } from "@effort/client-ts";
import type { BurstRequest, SkillCheck } from "@effort/ui/bridge";
import type { legacyWorkflow as runLegacyWorkflow } from "./cli.ts";
import { assertSkillList, effortArg } from "./desktopArguments.ts";
import { validOperationId } from "./requestPolicy.ts";
import type * as rex from "./rexConnection.ts";

type BurstDependencies = Pick<typeof rex, "requestOwner" | "changed" | "burstChanged"> & {
  legacyWorkflow: typeof runLegacyWorkflow;
};

export function createBurstActions({ requestOwner, changed, burstChanged, legacyWorkflow }: BurstDependencies) {
  const launches = managedLaunches(requestOwner, randomUUID, (op, params, options) => legacyWorkflow(op, params, options?.timeoutMs));
  return {
    burstCheck: async (effort: string, req: Omit<BurstRequest, "task">): Promise<SkillCheck> => {
      const name = effortArg(effort);
      const options = req ?? {};
      assertSkillList(options.skills);
      assertSkillList(options.without);
      return await launches.check(name, options) as SkillCheck;
    },
    operationLookup: async (effort: string, requestId: string) => {
      const target = effortArg(effort);
      if (!validOperationId(requestId)) throw Error("Invalid operation request ID.");
      return launches.lookup(target, requestId);
    },
    burst: async (effort: string, req: BurstRequest) => {
      const target = effortArg(effort);
      assertSkillList(req.skills);
      assertSkillList(req.without);
      if (req.requestId !== undefined && !validOperationId(req.requestId)) throw Error("Invalid burst request ID.");
      const { receipt, via } = await launches.launch(target, req);
      if (via === "local") changed({ effort: target });
      else burstChanged(target, receipt);
      return receipt;
    },
  };
}
