export type BurstDisplayTarget = { kind: "block" | "queue"; id: string };
type DisplayEvidence = { phase: "started" | "queued"; target: BurstDisplayTarget }
  | { phase: "failed" | "uncertain" | "in_progress" };

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const blockId = (value: unknown): value is string => typeof value === "string"
  && /^block:[\w-]{1,64}(?:@[a-z0-9][a-z0-9-]{0,31})?$/.test(value);
const queueId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9_-]{1,128}$/i.test(value);

/** Constrain evidence at the client boundary even when the bridge was built by another version. */
export function burstDisplayEvidence(value: unknown, effort: string, requestId: string): DisplayEvidence | null {
  if (!object(value) || value.effort !== effort || value.requestId !== requestId) return null;
  switch (value.phase) {
    case "started":
      return blockId(value.block) ? { phase: "started", target: { kind: "block", id: value.block } } : null;
    case "queued":
    case "starting":
      return queueId(value.queueId) ? { phase: "queued", target: { kind: "queue", id: value.queueId } } : null;
    case "failed":
    case "uncertain":
    case "in_progress":
      return { phase: value.phase };
    default:
      return null;
  }
}

export function queuedBurstEvidence(value: unknown, effort: string, requestId: string): DisplayEvidence | null {
  return object(value) && value.operation === "burst.create" ? burstDisplayEvidence(value.result, effort, requestId) : null;
}
