import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Checkout } from "../shared/effort.ts";
import type { CheckoutTouchResult, EngineOperation, EngineRequest } from "../shared/engineProtocol.ts";
import { canonicalCheckoutPath, changeHold, HeldError, holdsIn } from "./checkoutRuntime.ts";
import { configFiles, effortSession, loadConfig, loadState, sessions, type Bag } from "./core.ts";
import { context } from "./forks.ts";
import { collect } from "./model.ts";
import { topLevel } from "./gitinfo.ts";
import { guardDir, readRegistry } from "./ownership.ts";
import { withProjectResolution } from "./projectConfig.ts";
import { changedOf, runTouch, writerCommand } from "./sharedCheckouts.ts";

type CheckoutOperation = Extract<EngineOperation, `checkout.${string}`>;
type CheckoutRequest = Extract<EngineRequest, { op: CheckoutOperation }>;

export function checkoutOperation(request: EngineRequest): request is CheckoutRequest {
  return request.op.startsWith("checkout.");
}

/**
 * Every checkout of the effort. With no Rex session (after Archive, or once it is gone) no block works anywhere, but
 * the effort's records still name the worktrees it made: those are listed from the records, so they can be abandoned.
 */
export async function listCheckouts(cfg: Bag): Promise<Checkout[]> {
  if (!effortSession(cfg, sessions())) return (await context(cfg, undefined, [])).rows as Checkout[];
  return (await collect(cfg)).checkouts;
}

/** Only a registered effort's real guard can write through the host. Standalone guards continue in the hook CLI. */
function registeredGuards() {
  const guards = new Map<string, { effort: string; state: string; dir: string }[]>();
  for (const file of configFiles()) {
    try {
      const cfg = loadConfig(file);
      const state = resolve(cfg.state);
      const directory = canonicalCheckoutPath(dirname(state));
      for (const checkout of Object.keys(loadState(cfg).checkout_policy ?? {})) {
        const guard = { effort: cfg.name, state, dir: guardDir(directory, checkout) };
        const existing = guards.get(checkout);
        if (existing) existing.push(guard);
        else guards.set(checkout, [guard]);
      }
    } catch {
      /* Another effort's unreadable configuration does not take this hook down. */
    }
  }
  const includesFile = (path: string) => {
    try {
      const parent = canonicalCheckoutPath(dirname(path));
      return [...guards.keys()].some((checkout) => {
        const fromCheckout = relative(checkout, parent);
        return fromCheckout !== ".." && !fromCheckout.startsWith("../") && !isAbsolute(fromCheckout);
      });
    } catch {
      return false;
    }
  };
  const accept = (directory: string, checkout: string) => {
    try {
      const dir = realpathSync(directory);
      const cfg = guards.get(checkout)?.find(candidate => candidate.dir === dir);
      if (!cfg || !lstatSync(join(dir, "policy.json"), { throwIfNoEntry: false })?.isFile()) return false;
      const registry = readRegistry(dir);
      return !!registry && registry.effort === cfg.effort && resolve(registry.state) === cfg.state;
    } catch {
      return false;
    }
  };
  return { includesFile, accept };
}

export async function runWorkflowOperation(op: CheckoutOperation, params: CheckoutRequest["params"], signal?: AbortSignal) {
  const request = { op, params } as CheckoutRequest;
  return withProjectResolution(async () => {
    if (request.op === "checkout.touched") {
      const warnings: string[] = [];
      const guards = registeredGuards();
      if (!request.params.files.every(guards.includesFile)) return { status: "use-local" } satisfies CheckoutTouchResult;
      const output = runTouch(request.params, { guard: guards.accept, warn: (message) => warnings.push(message) });
      return (output === null ? { status: "use-local" } : { status: "done", output, warnings }) satisfies CheckoutTouchResult;
    }
    const cfg = loadConfig(request.params.effort, { allowPath: false });
    switch (request.op) {
      case "checkout.tryHold": {
        const { items, forBlock, caller } = request.params;
        try {
          return { status: "held", hold: await changeHold(cfg, "hold", items, forBlock, caller) };
        } catch (error) {
          if (error instanceof HeldError) return { status: "busy", taken: error.taken };
          throw error;
        }
      }
      case "checkout.hold":
      case "checkout.release": {
        const { items, forBlock, caller } = request.params;
        return changeHold(cfg, request.op === "checkout.hold" ? "hold" : "release", items, forBlock, caller);
      }
      case "checkout.holds":
        return holdsIn(cfg);
      case "checkout.writer": {
        const { by } = request.params;
        const path = request.params.path ? topLevel(request.params.path) ?? undefined : undefined;
        const warnings: string[] = [];
        const message = await writerCommand(cfg, request.params, { path, by, signal, warn: (warning) => warnings.push(warning) });
        return { message, warnings };
      }
      case "checkout.changed":
        return changedOf(cfg, request.params.block);
      case "checkout.list":
        return listCheckouts(cfg);
    }
  });
}
