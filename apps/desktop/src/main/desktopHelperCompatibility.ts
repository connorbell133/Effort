import { AsyncLocalStorage } from "node:async_hooks";
import { EngineError, NODE_ENGINE_IMPLEMENTATION, type OwnerLink } from "@effort/client-ts";

export type DesktopHelperOwner = Pick<OwnerLink, "operations" | "implementation" | "generation" | "assertCurrent" | "onDisconnect"> & {
  host: string;
  version: number;
  legacyHelperAvailable: boolean;
};

const forwardedRequest = new AsyncLocalStorage<true>();
export const fromForwardedDesktop = <T>(run: () => T): T => forwardedRequest.run(true, run);

export function desktopHelperRoute(owner: DesktopHelperOwner, host: string, required: readonly string[]) {
  owner.assertCurrent();
  if (owner.host !== host) throw new EngineError("unavailable_before_dispatch", "The selected owner changed.");
  if (owner.version !== 0 && owner.version !== 1) throw new EngineError("unsupported_version", "Unsupported engine protocol version.");
  if (required.every(operation => owner.operations.includes(operation))) return "owner";
  // The helpers are the supplied Node engine. They stand in only for a Node owner, or one too old to say what it is.
  const nodeOwner = owner.implementation === null || owner.implementation === NODE_ENGINE_IMPLEMENTATION;
  if (host === "local" && !forwardedRequest.getStore() && owner.legacyHelperAvailable && nodeOwner) return "helper";
  throw new EngineError("unsupported_operation", "The selected host does not support this operation.");
}
