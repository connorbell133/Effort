import { archivedScreen } from "../adapters/transcriptHistory.ts";
import { ENGINE_PROTOCOL_VERSION, validateEngineRequest } from "../shared/engineProtocol.ts";
import { stateDir } from "./core.ts";

/** Compatibility reads use the same scope and validators as the live owner. */
export async function desktopRead([op, json, ...extra]: string[]) {
  if (!json || extra.length) throw Error("Expected a desktop read operation and its parameters.");
  const request = validateEngineRequest({ version: ENGINE_PROTOCOL_VERSION, id: 1, op, params: JSON.parse(json) });
  switch (request.op) {
    case "archived.screen": return archivedScreen(stateDir, request.params.block);
    case "project.lead.binding": {
      const { runWorkflowOperation } = await import("./provisioningOperations.ts");
      return runWorkflowOperation(request.op, request.params);
    }
    default: throw Error("Expected an archived screen or project lead binding read.");
  }
}
