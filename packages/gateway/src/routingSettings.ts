import { readFileSync } from "node:fs";
import { join } from "node:path";
import { effortHome } from "./paths.ts";

export function readRoutingSettings(): { hosts?: unknown; bridgeNames?: unknown } {
  try {
    const value: unknown = JSON.parse(readFileSync(join(effortHome(), "burst.json"), "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("burst.json: expected a settings object");
    const { hosts, bridgeNames } = value as Record<string, unknown>;
    return { hosts, bridgeNames };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}
