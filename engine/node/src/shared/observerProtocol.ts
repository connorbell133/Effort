import type { ObserverRequest } from "./projectionProtocol.ts";

function target(kind: "session" | "block", value: unknown) {
  if (typeof value !== "string" || !value.startsWith(kind + ":") || !/^[\w-]{1,64}$/.test(value.slice(kind.length + 1)))
    throw new Error(`expected a full Rex ${kind} ID`);
  return value;
}

export function parseObserverRequest(value: unknown): ObserverRequest {
  if (typeof value !== "object" || value === null || !("id" in value) ||
      typeof value.id !== "number" || !Number.isSafeInteger(value.id))
    throw Error("expected a request ID");
  const { id } = value;
  switch ("op" in value ? value.op : undefined) {
    case "ping": return { id, op: "ping" };
    case "sessions": return { id, op: "sessions" };
    case "blocks": return { id, op: "blocks", session: target("session", "session" in value ? value.session : undefined) };
    case "screen": return { id, op: "screen", block: target("block", "block" in value ? value.block : undefined) };
    default: throw Error("unsupported read operation");
  }
}
