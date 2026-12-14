import type { Bridge, HarnessKind } from "@effort/ui/bridge";
import { legacyHarnessRead } from "./cli.ts";

type Discovery = Required<Pick<Bridge, "commands" | "models" | "profileModels">>;

function blockParams(block: string, hint?: string | null) {
  // Unknown or malformed Board hints used to fall back to process detection.
  return typeof hint === "string" && /^[\w-]{1,40}$/.test(hint) ? { block, harness: hint } : { block };
}

type Read = typeof import("./rexConnection.ts").viaServe;

export function profileCatalog(read: Read, compat = legacyHarnessRead) {
  return async (kind: HarnessKind) => {
    const result = await read("harness.profileModels", { kind }, () => compat("harness.profileModels", { kind }), "compatibility");
    // The first version advertised only a model list. Do not guess effort levels or retry a successful read.
    return Array.isArray(result) ? { models: result, efforts: [] } : result;
  };
}

export function harnessReads(
  read: Read,
  compat = legacyHarnessRead,
): Discovery {
  const catalog = profileCatalog(read, compat);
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
