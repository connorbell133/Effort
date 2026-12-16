/**
 * A call the host could not answer because its engine is starting, not running, can't reach Rex or did not answer
 * in time, or because another host could not be reached. The HTTP bridge
 * answers these 503 with one of these codes (packages/gateway engineAvailability.ts) and the message every screen
 * shows, so the dashboard, the sidebar and the Team Lead page all give the same cause (EFT-277, EFT-278).
 */
export const HOST_UNAVAILABLE_CODES = [
  "engine_starting", "engine_stopped", "rex_unavailable", "engine_unresponsive", "host_unreachable",
] as const;
export type HostUnavailableCode = typeof HOST_UNAVAILABLE_CODES[number];

/** The code and message of a host-unavailable failure, or null for any other error. */
export function hostUnavailable(error: unknown): { code: HostUnavailableCode; message: string } | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (!hostUnavailableCode(code)) return null;
  const message = error instanceof Error ? error.message : "";
  return message ? { code: code as HostUnavailableCode, message } : null;
}

export const hostUnavailableCode = (code: unknown): code is HostUnavailableCode =>
  HOST_UNAVAILABLE_CODES.includes(code as HostUnavailableCode);
