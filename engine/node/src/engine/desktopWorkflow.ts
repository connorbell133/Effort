import { BURST_WORKER_TIMEOUT_MS, checkDependentPlacement, EngineError, ENGINE_PROTOCOL_VERSION, validateEngineRequest, type EngineRequest } from "../shared/engineProtocol.ts";
import { adoptAudience } from "./audience.ts";
import { advancedWorkflowTimeout } from "../shared/advancedWorkflow.ts";
import { PROVISIONING_TIMEOUT_MS } from "../shared/provisioning.ts";
import { withCommandDeadline } from "./commandDeadline.ts";
import { probeLiveOwner, type LiveOwner } from "../node/engineLifecycle.ts";

const NODE_ENGINE_IMPLEMENTATION = "effort-node";

/**
 * The helper stands in only for a running Node owner that lacks the operation (EFT-204). With no owner, another engine
 * implementation, or an owner that accepts the operation itself, the request belongs to the owner.
 */
export function helperRefusal(owner: LiveOwner | null, op: string): string | null {
  if (!owner) return "No supported engine owner is running. Start the engine and send this request to it.";
  if (owner.implementation !== null && owner.implementation !== NODE_ENGINE_IMPLEMENTATION)
    return "The running engine is not the supplied Node engine, so its helper cannot act for it.";
  if (owner.operations?.includes(op)) return "The running engine accepts " + op + ". Send the request to it.";
  return null;
}

/** Run the same checked operation in the installed engine when an older owner cannot accept it. */
async function dispatch(request: EngineRequest) {
  switch (request.op) {
    case "checkout.action":
    case "switch.check":
    case "switch.harness": {
      const action = request.op === "checkout.action" ? request.params.action : undefined;
      const { workerMs } = advancedWorkflowTimeout(request.op, action);
      const { runWorkflowOperation } = await import("./advancedOperations.ts");
      return withCommandDeadline(Date.now() + workerMs,
        () => runWorkflowOperation(request.op, request.params, AbortSignal.timeout(workerMs)));
    }
    case "project.inspect":
    case "project.provider":
    case "project.git":
    case "effort.create":
    case "effort.init":
    case "project.lead.open":
    case "provisioning.resume": {
      const { runWorkflowOperation } = await import("./provisioningOperations.ts");
      return withCommandDeadline(Date.now() + PROVISIONING_TIMEOUT_MS,
        () => runWorkflowOperation(request.op, request.params, AbortSignal.timeout(PROVISIONING_TIMEOUT_MS)));
    }
    case "call": {
      const { sessions } = await import("./core.ts");
      return { sessions: sessions().map(({ session_id, label }) => ({ session_id, label })) };
    }
    case "burst.check": {
      const { loadConfig } = await import("./core.ts");
      const { burstCheck } = await import("./burstCheck.ts");
      const { effort, profile, name, repo, dir, base, after, skills, without } = request.params;
      checkDependentPlacement(request.params);
      return withCommandDeadline(Date.now() + 25_000, () => burstCheck(loadConfig(effort, { allowPath: false }), {
        profile, name, repo, dir, base, after, skill: skills, without_skill: without, approved: true, from_orchestrator: !after,
      }));
    }
    case "burst.create": {
      const { submitBurst } = await import("./burstReceipts.ts");
      return withCommandDeadline(Date.now() + BURST_WORKER_TIMEOUT_MS,
        () => submitBurst(request.params, AbortSignal.timeout(BURST_WORKER_TIMEOUT_MS)));
    }
    case "operation.lookup":
      return (await import("./burstReceipts.ts")).lookupBurstOperation(request.params.effort, request.params.requestId);
    default:
      throw new EngineError("unsupported_operation", "Unsupported desktop workflow: " + request.op);
  }
}

export async function desktopWorkflow(args: string[], probe: () => Promise<LiveOwner | null> = probeLiveOwner) {
  // Only the desktop app runs this private command: it is the app's request, answered in the app's words.
  adoptAudience({ audience: "app" });
  let request: EngineRequest;
  try {
    if (args.length !== 2) throw Error("The private desktop workflow requires an operation and its parameters.");
    request = validateEngineRequest({ version: ENGINE_PROTOCOL_VERSION, id: 1, op: args[0], params: JSON.parse(args[1]!) });
  } catch (error) {
    return { ok: false, code: "invalid_request", message: error instanceof Error ? error.message : String(error) };
  }
  const refusal = helperRefusal(await probe(), request.op);
  if (refusal) return { ok: false, code: "unsupported_operation", message: refusal };
  try {
    return { ok: true, result: await dispatch(request) ?? null };
  } catch (error) {
    const code = error instanceof EngineError && ["invalid_request", "unsupported_operation"].includes(error.code) ? error.code : "operation_failed";
    return { ok: false, code, message: error instanceof Error ? error.message : String(error) };
  }
}
