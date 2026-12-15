import { EngineError, type EngineOperation } from "./protocol.js";
import { matchesSchema } from "./schemaValidation.js";
import { frames, results, schemas } from "./validation.generated.js";

export class EngineContractError extends EngineError {
  readonly operation: EngineOperation | "ping";

  constructor(operation: EngineOperation | "ping", frame: "response" | "result", uncertain: boolean) {
    super(uncertain ? "disconnected_after_dispatch" : "operation_failed",
      "The engine returned an invalid " + frame + " for " + operation + ".", { afterDispatch: true });
    this.name = "EngineContractError";
    this.operation = operation;
  }
}

const resolveSchema = (id: number) => ({ schema: schemas[id]!, context: undefined });
const matches = (id: number, value: unknown) => matchesSchema(schemas[id]!, value, resolveSchema, undefined);

export function matchesFrame(frame: keyof typeof frames, value: unknown): boolean {
  return matches(frames[frame], value);
}

export function matchesResult(operation: EngineOperation, value: unknown): boolean {
  return matches(results[operation], value);
}
