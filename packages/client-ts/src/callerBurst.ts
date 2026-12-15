import type { WireObject } from "./protocol.js";

type CallerBurstCreateOperation = "burst.cli.create" | "burst.caller.create";

export function isCallerBurstCreate(operation: string): operation is CallerBurstCreateOperation {
  return operation === "burst.cli.create" || operation === "burst.caller.create";
}

function object(value: unknown): value is WireObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function submissionFields(operation: CallerBurstCreateOperation, params: WireObject): WireObject | undefined {
  if (operation === "burst.cli.create") return params;
  const { caller, ...submission } = params;
  if (!object(caller) || typeof caller.cwd !== "string" || Object.keys(caller).some(key => key !== "cwd" && key !== "block")
    || Object.hasOwn(submission, "cwd") || Object.hasOwn(submission, "block") || Object.hasOwn(submission, "by")
    || !object(submission.options) || Object.hasOwn(submission.options, "approved")) return;
  return { ...submission, ...caller };
}

function orderedJSON(value: WireObject) {
  return JSON.stringify(value, (_key, field) => object(field)
    ? Object.fromEntries(Object.keys(field).sort().map(name => [name, field[name]]))
    : field);
}

/** Match caller-neutral intents without weakening the v1 CLI's exact input comparisons. */
export function equivalentCallerBurstInputs(
  originalOp: string, originalParams: WireObject, nextOp: string, nextParams: WireObject,
): boolean {
  if (!isCallerBurstCreate(originalOp) || !isCallerBurstCreate(nextOp)
    || originalOp === "burst.cli.create" && nextOp === "burst.cli.create") return false;
  const original = submissionFields(originalOp, originalParams);
  const next = submissionFields(nextOp, nextParams);
  return !!original && !!next && orderedJSON(original) === orderedJSON(next);
}
