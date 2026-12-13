import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { effortHome } from "../main/effortPaths.ts";

export type TelemetryConsent = { diagnostics: boolean; usage: boolean; region: "us" | "eu" };
const localOnly: TelemetryConsent = { diagnostics: false, usage: false, region: "us" };
const maxConsentBytes = 4096;

/** Only the current account's local file grants consent, even when the bridge can edit ordinary settings. */
export function readTelemetryConsent(path = join(effortHome(), "telemetry-consent.json")): TelemetryConsent {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maxConsentBytes || info.uid !== process.getuid?.() || (info.mode & 0o022))
      return { ...localOnly };
    const buffer = Buffer.alloc(maxConsentBytes + 1);
    const bytes = readSync(fd, buffer);
    if (bytes > maxConsentBytes) return { ...localOnly };
    const consent = JSON.parse(buffer.subarray(0, bytes).toString("utf8"));
    if (!consent || typeof consent !== "object" || Array.isArray(consent)) return { ...localOnly };
    const region = Object.hasOwn(consent, "region") ? consent.region : "us";
    if (region !== "us" && region !== "eu") return { ...localOnly };
    return {
      diagnostics: Object.hasOwn(consent, "diagnostics") && consent.diagnostics === true,
      usage: Object.hasOwn(consent, "usage") && consent.usage === true,
      region,
    };
  } catch {
    return { ...localOnly };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
