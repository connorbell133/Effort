import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { effortHome } from "./paths.ts";

export function legacyConnectionsAvailable(home = effortHome()): boolean {
  return !lstatSync(join(home, "host-connections.v1.json"), { throwIfNoEntry: false });
}

export function readRoutingSettings(): { hosts?: unknown; bridgeNames?: unknown } {
  const legacy = legacyConnectionsAvailable();
  try {
    const value: unknown = JSON.parse(readFileSync(join(effortHome(), "burst.json"), "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("burst.json: expected a settings object");
    const { hosts, bridgeNames } = value as Record<string, unknown>;
    return legacy ? { hosts, bridgeNames } : { bridgeNames };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}
