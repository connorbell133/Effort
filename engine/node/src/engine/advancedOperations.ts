import type { Checkout } from "../shared/effort.ts";
import type { CheckoutCaller } from "../shared/advancedWorkflow.ts";
import { checkoutActionRequest, checkoutIdentity, CHECKOUT_ACTIONS } from "../shared/checkoutActions.ts";
import type { EngineParams } from "../shared/engineProtocol.ts";
import { loadConfig, effortSessionId } from "./core.ts";
import { context, runCheckoutCommand } from "./forks.ts";
import { switchCheck, switchHarness } from "./switch.ts";

export type AdvancedRequest = {
  [K in "checkout.run" | "checkout.action" | "switch.check" | "switch.harness"]: { op: K; params: EngineParams<K> };
}["checkout.run" | "checkout.action" | "switch.check" | "switch.harness"];

function workerCaller(caller?: CheckoutCaller) {
  // Each command runs in its own worker. Never give desktop/browser calls the Rex identity of the daemon's launcher.
  delete process.env.REX_BLOCK;
  delete process.env.REX_SESSION;
  if (caller?.block) process.env.REX_BLOCK = caller.block;
  process.env.REX_EFFORT_BY = caller?.actor || "engine";
}

/** Entry point for the host's isolated workflow worker. The bridge never supplies local CLI caller context. */
export async function runWorkflowOperation(op: AdvancedRequest["op"], params: AdvancedRequest["params"], signal: AbortSignal) {
  const request = { op, params } as AdvancedRequest;
  workerCaller("caller" in request.params ? request.params.caller : undefined);
  signal.throwIfAborted();
  const cfg = loadConfig(request.params.effort, { allowPath: false });
  if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
  switch (request.op) {
    case "checkout.run": {
      const { request: command, caller } = request.params;
      return runCheckoutCommand(cfg, command, await context(cfg), caller, { signal, hosted: true });
    }
    case "checkout.action": {
      const { action, path, name, expected } = request.params;
      const ctx = await context(cfg);
      const command = checkoutActionRequest(action, path, ctx.rows as Checkout[], CHECKOUT_ACTIONS.map(a => a.id), name, expected);
      const selected = ctx.rows.find(row => row.path === path) as Checkout;
      return runCheckoutCommand(cfg, command, ctx, { cwd: path }, { expectedPath: path, expected: checkoutIdentity(selected), signal, hosted: true });
    }
    case "switch.check": {
      const { target, agent, model, level, without, exact } = request.params;
      return switchCheck(cfg, effortSessionId(cfg), target, agent, model, level, without, exact);
    }
    case "switch.harness": {
      const { target, agent, model, level, interrupt, without, exact } = request.params;
      return switchHarness(cfg, effortSessionId(cfg), target, agent, model, level, interrupt, without, { exact, signal });
    }
  }
}
