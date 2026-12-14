import type { HarnessCatalog } from "@effort/client-ts";
import type { Bridge, HarnessKind } from "@effort/ui/bridge";
import { legacyHarnessRead } from "./cli.ts";

type Discovery = Required<Pick<Bridge, "commands" | "models" | "profileModels">>;

function blockParams(block: string, hint?: string | null) {
  // Unknown or malformed Board hints used to fall back to process detection.
  return typeof hint === "string" && /^[\w-]{1,40}$/.test(hint) ? { block, harness: hint } : { block };
}

type Read = typeof import("./rexConnection.ts").viaServe;

function readProfileModels(read: Read, compat: typeof legacyHarnessRead) {
  return async (kind: HarnessKind): Promise<HarnessCatalog> => {
    const params = { kind };
    const result: unknown = await read("harness.profileModels", params, () => compat("harness.profileModels", params), "compatibility");
    if (Array.isArray(result)) return { models: result, efforts: [] };
    // One earlier build returned a catalog under the original operation name.
    if (result && typeof result === "object" && "models" in result && Array.isArray(result.models)
      && "efforts" in result && Array.isArray(result.efforts) && result.efforts.every(level => typeof level === "string")) {
      return { models: result.models, efforts: result.efforts };
    }
    throw Error("The engine returned an invalid harness model list.");
  };
}

export function profileCatalog(read: Read, compat = legacyHarnessRead) {
  const older = readProfileModels(read, compat);
  return (kind: HarnessKind) => read("harness.catalog", { kind }, () => older(kind), "compatibility");
}

export function harnessReads(
  read: Read,
  compat = legacyHarnessRead,
): Discovery {
  const catalog = readProfileModels(read, compat);
  return {
    commands(block, hint) {
      const params = blockParams(block, hint);
      return read("harness.commands", params, () => compat("harness.commands", params), "compatibility");
    },
    models(block, hint) {
      const params = blockParams(block, hint);
      return read("harness.models", params, () => compat("harness.models", params), "compatibility");
    },
    async profileModels(kind) {
      if (kind !== "claude" && kind !== "codex" && kind !== "opencode") return [];
      return (await catalog(kind)).models;
    },
  };
}
