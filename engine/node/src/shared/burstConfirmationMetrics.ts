export const BURST_CONFIRMATION_CHANNEL = "desktop:burst-confirmation";
export const BURST_CONFIRMATION_LIMIT = 256;
export const validBurstConfirmationId = (id: unknown): id is string =>
  typeof id === "string" && /^incident-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);

export type BurstPresentation = "pending" | "confirmed" | "unconfirmed" | "excluded" | "unknown";
export interface BurstConfirmationMetric {
  id: string;
  submittedAt: number;
  observedAt: number;
  source: "desktop" | "browser";
  build: string;
  phase: "started" | "queued" | null;
  status: BurstPresentation;
  elapsedMs: number | null;
  recoveredAt: number | null;
}

const lifetime = 180_000;
const fields = [
  "id", "submittedAt", "observedAt", "source", "build", "phase", "status", "elapsedMs", "recoveredAt",
];
const clock = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** This schema accepts only the local timing projection, including its ephemeral synthetic ID. */
export function burstConfirmationMetric(value: unknown, now = Date.now()): BurstConfirmationMetric | null {
  if (!value || typeof value !== "object") return null;
  const keys = Object.keys(value);
  if (keys.length !== fields.length || keys.some(key => !fields.includes(key))) return null;
  const { id, submittedAt, observedAt, source, build, phase, status, elapsedMs, recoveredAt } = value as BurstConfirmationMetric;
  if (!validBurstConfirmationId(id) || !clock(submittedAt) || !clock(observedAt) ||
    observedAt < submittedAt || observedAt > now + 30_000 || (status !== "excluded" && observedAt - submittedAt > lifetime) ||
    (source !== "desktop" && source !== "browser") || typeof build !== "string" || build.length > 40 ||
    !/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc|dev)(?:\.\d{1,6})?)?$/.test(build) ||
    (phase !== null && phase !== "started" && phase !== "queued") ||
    !["pending", "confirmed", "unconfirmed", "excluded", "unknown"].includes(status) ||
    ((status === "confirmed" || status === "unconfirmed") && phase === null) ||
    (status === "confirmed" ? !clock(elapsedMs) || elapsedMs > lifetime : elapsedMs !== null) ||
    (recoveredAt !== null && (status !== "confirmed" || !clock(recoveredAt) || recoveredAt < submittedAt || recoveredAt > observedAt)))
    return null;
  return { id, submittedAt, observedAt, source, build, phase, status, elapsedMs, recoveredAt };
}
