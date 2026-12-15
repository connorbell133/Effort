import { ENGINE_PROTOCOL_VERSION, EngineError, validateEngineRequest } from "../shared/engineProtocol.ts";
import { runWorkflowOperation } from "./configEdits.ts";
import { defaults, loadConfig } from "./core.ts";
import { config } from "./localCommands.ts";

type Reply = { ok: true; result: unknown } | { ok: false; code: "invalid_request" | "operation_failed"; message: string };

/** Direct, local config operations retain the editor's legacy settings scope without running the CLI. */
export async function desktopConfig([op, json, ...extra]: string[]): Promise<Reply> {
  try {
    if (!json || extra.length) throw new EngineError("invalid_request", "Expected a desktop config operation and its parameters.");
    const request = validateEngineRequest({ version: ENGINE_PROTOCOL_VERSION, id: 1, op, params: JSON.parse(json) });
    switch (request.op) {
      case "project.config.update":
      case "prompt.write":
      case "notes.append":
        return { ok: true, result: await runWorkflowOperation(request.op, request.params) };
      case "settings.set":
      case "settings.patch":
      case "settings.unset": {
        const { scope, key } = request.params;
        const global = scope.kind === "global";
        const cfg = global ? { ...defaults, name: "", session: "" } : loadConfig(scope.effort, { allowPath: false });
        const value = request.op === "settings.set" ? request.params.value
          : request.op === "settings.patch" ? JSON.stringify(request.params.fields) : undefined;
        await config(cfg, { op: request.op.slice("settings.".length), glob: global, key, value });
        return { ok: true, result: null };
      }
      default:
        throw new EngineError("invalid_request", "Expected a supported desktop config operation.");
    }
  } catch (error) {
    const code = error instanceof SyntaxError || error instanceof EngineError && error.code === "invalid_request"
      ? "invalid_request" : "operation_failed";
    return { ok: false, code, message: error instanceof Error ? error.message : String(error) };
  }
}
