import { ENGINE_PROTOCOL_VERSION, validateEngineRequest } from "../shared/engineProtocol.ts";

/** Run the same checked operation in the installed engine when an older owner cannot accept it. */
export async function desktopWorkflow(args: string[]) {
  if (args.length !== 2) throw Error("The private desktop workflow requires an operation and its parameters.");
  const request = validateEngineRequest({ version: ENGINE_PROTOCOL_VERSION, id: 1, op: args[0], params: JSON.parse(args[1]!) });
  switch (request.op) {
    case "checkout.action":
    case "switch.check":
    case "switch.harness":
      return (await import("./advancedOperations.ts")).runWorkflowOperation(request.op, request.params, new AbortController().signal);
    case "project.inspect":
    case "project.provider":
    case "project.git":
      return (await import("./provisioningOperations.ts")).runWorkflowOperation(request.op, request.params);
    default:
      throw Error("Unsupported desktop workflow: " + request.op);
  }
}
