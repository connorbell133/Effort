import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Checkout } from "../shared/effort.ts";
import type { EngineOperation, EngineRequest } from "../shared/engineProtocol.ts";
import { canonicalCheckoutPath, changeHold, holdsIn } from "./checkoutRuntime.ts";
import { configFiles, loadConfig, type Bag } from "./core.ts";
import type { EditGuard } from "./guard.ts";
import { collect } from "./model.ts";
import { guardDir, readRegistry } from "./ownership.ts";
import { withProjectResolution } from "./projectConfig.ts";
import { changedOf, runTouch, writerCommand } from "./sharedCheckouts.ts";

type CheckoutOperation = Extract<EngineOperation, `checkout.${string}`>;
type CheckoutRequest = Extract<EngineRequest, { op: CheckoutOperation }>;

export function checkoutOperation(op: EngineOperation): op is CheckoutOperation {
  return op.startsWith("checkout.");
}

export async function listCheckouts(cfg: Bag): Promise<Checkout[]> {
  return (await collect(cfg)).checkouts;
}

/** Only a registered effort's real guard can write through the host. Standalone guards continue in the hook CLI. */
function registeredGuard(): EditGuard {
  const configs = configFiles().flatMap((file) => {
    try {
      const cfg = loadConfig(file);
      return [{ effort: cfg.name, state: resolve(cfg.state), directory: canonicalCheckoutPath(dirname(cfg.state)) }];
    } catch {
      return []; // Another effort's unreadable configuration does not take this hook down.
    }
  });
  return (directory, checkout) => {
    try {
      const dir = realpathSync(directory);
      const cfg = configs.find((c) => guardDir(c.directory, checkout) === dir);
      if (!cfg || !lstatSync(join(dir, "policy.json"), { throwIfNoEntry: false })?.isFile()) return false;
      const registry = readRegistry(dir);
      return !!registry && registry.effort === cfg.effort && resolve(registry.state) === cfg.state;
    } catch {
      return false;
    }
  };
}

export async function runWorkflowOperation(op: CheckoutOperation, params: CheckoutRequest["params"]) {
  const request = { op, params } as CheckoutRequest;
  return withProjectResolution(async () => {
    if (request.op === "checkout.touched") {
      const warnings: string[] = [];
      const output = runTouch(request.params, { guard: registeredGuard(), warn: (message) => warnings.push(message) });
      return output === null ? null : { output, warnings };
    }
    const cfg = loadConfig(request.params.effort, { allowPath: false });
    switch (request.op) {
      case "checkout.hold":
      case "checkout.release": {
        const { items, forBlock, caller } = request.params;
        return changeHold(cfg, request.op === "checkout.hold" ? "hold" : "release", items, forBlock, caller);
      }
      case "checkout.holds":
        return holdsIn(cfg);
      case "checkout.writer": {
        const { path, by } = request.params;
        const warnings: string[] = [];
        const message = writerCommand(cfg, request.params, { path, by, warn: (warning) => warnings.push(warning) });
        return { message, warnings };
      }
      case "checkout.changed":
        return changedOf(cfg, request.params.block);
      case "checkout.list":
        return listCheckouts(cfg);
    }
  });
}
