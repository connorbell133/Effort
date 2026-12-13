import type { Bridge } from "@effort/ui/bridge";
import { legacyHarnessRead } from "./cli.ts";

type Discovery = Required<Pick<Bridge, "commands" | "models" | "profileModels">>;

function blockParams(block: string, hint?: string | null) {
  // Unknown or malformed Board hints used to fall back to process detection.
  return typeof hint === "string" && /^[\w-]{1,40}$/.test(hint) ? { block, harness: hint } : { block };
}

export function harnessReads(
  read: typeof import("./rexConnection.ts").viaServe,
  compat = legacyHarnessRead,
): Discovery {
  return {
    commands(block, hint) {
      const params = blockParams(block, hint);
      return read("harness.commands", params, () => compat("harness.commands", params), "compatibility");
    },
    models(block, hint) {
      const params = blockParams(block, hint);
      return read("harness.models", params, () => compat("harness.models", params), "compatibility");
    },
    profileModels(kind) {
      if (kind !== "claude" && kind !== "codex" && kind !== "opencode") return Promise.resolve([]);
      return read("harness.profileModels", { kind }, () => compat("harness.profileModels", { kind }), "compatibility");
    },
  };
}
