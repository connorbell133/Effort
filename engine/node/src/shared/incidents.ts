export const rendererFailureCodes = ["renderer.bootstrap", "renderer.error", "renderer.rejection", "renderer.boundary"] as const;
export const rendererFrames = ["renderer.bootstrap", "renderer.root", "renderer.route", "renderer.dashboard",
  "renderer.chat", "renderer.settings", "renderer.bridge", "renderer.bundle", "renderer.unknown"] as const;
export const desktopIncidentCodes = ["electron.renderer-crash", "electron.renderer-oom", "electron.renderer-killed",
  "electron.renderer-launch-failed", "electron.renderer-integrity", "electron.renderer-abnormal", "electron.renderer-hang"] as const;
const uiCodes = ["ui.stale-view", "ui.notification-failed", "ui.recovered"] as const;
const phases = ["started", "queued"] as const;
const revisions = ["unchanged", "advanced", "unavailable"] as const;
const causes = ["not_in_board", "render_missing", "notification_missing"] as const;

export type RendererFailureCode = (typeof rendererFailureCodes)[number];
export type RendererFrame = (typeof rendererFrames)[number];
export type IncidentCorrelation = `incident-${string}`;
type RendererFailure = { code: RendererFailureCode; frame: RendererFrame };
type UIIncident = {
  code: (typeof uiCodes)[number];
  frame: "ui.burst-confirmation";
  correlation: IncidentCorrelation;
  phase: (typeof phases)[number];
  revision: (typeof revisions)[number];
  cause: (typeof causes)[number];
};
export type DesktopIncident = { code: (typeof desktopIncidentCodes)[number]; frame: "electron.window" };
export type RendererIncident = RendererFailure | UIIncident;
export type IncidentEvent = RendererIncident | DesktopIncident;
export type IncidentScope = "desktop" | "browser";
type IncidentDay = { day: number; count: number };
export type IncidentRecord = IncidentEvent & { build: string; firstSeen: number; lastSeen: number; count: number; days: IncidentDay[] };
export type IncidentPreview = { version: 1; scope: IncidentScope; incidents: IncidentRecord[]; evictedGroups: number };
export type IncidentBridge = {
  record(event: RendererIncident): Promise<void>;
  preview(): Promise<IncidentPreview>;
};

export const INCIDENT_RECORD_CHANNEL = "desktop:incidents:record";
export const INCIDENT_PREVIEW_CHANNEL = "desktop:incidents:preview";
export const INCIDENT_STORAGE_KEY = "effort.local-incidents.v1";
export const INCIDENT_GROUP_LIMIT = 40;
export const INCIDENT_DAY_LIMIT = 35;
export const INCIDENT_FILE_BYTES = 96_000;
const MS_PER_DAY = 86_400_000;
const countLimit = 1_000_000;
const objects = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const inList = <T extends string>(value: unknown, options: readonly T[]): value is T =>
  options.some(option => option === value);
const correlationId = (value: unknown): value is IncidentCorrelation =>
  typeof value === "string" && /^incident-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const safeInteger = (value: unknown, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
const keysWithin = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));

export function incidentBuild(value: unknown): string {
  // Only the app's checked version travels with an incident. Paths and runtime version strings have no place here.
  return typeof value === "string" &&
    /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc|dev)(?:\.\d{1,6})?)?$/.test(value) ? value : "unknown";
}

export function parseRendererIncident(value: unknown): RendererIncident | undefined {
  if (!objects(value)) return;
  const { code, frame, correlation, phase, revision, cause } = value;
  if (inList(code, rendererFailureCodes) && inList(frame, rendererFrames) && keysWithin(value, ["code", "frame"]))
    return { code, frame };
  if (inList(code, uiCodes) && frame === "ui.burst-confirmation" && correlationId(correlation) &&
      inList(phase, phases) && inList(revision, revisions) && inList(cause, causes) &&
      keysWithin(value, ["code", "frame", "correlation", "phase", "revision", "cause"]))
    return { code, frame, correlation, phase, revision, cause };
}

export function parseIncident(value: unknown): IncidentEvent | undefined {
  const renderer = parseRendererIncident(value);
  if (renderer) return renderer;
  if (objects(value) && inList(value.code, desktopIncidentCodes) && value.frame === "electron.window" &&
      keysWithin(value, ["code", "frame"])) return { code: value.code, frame: value.frame };
}

export function emptyIncidentPreview(scope: IncidentScope): IncidentPreview {
  return { version: 1, scope, incidents: [], evictedGroups: 0 };
}

function readDays(value: unknown, now: number): IncidentDay[] {
  if (!Array.isArray(value)) return [];
  const today = Math.floor(now / MS_PER_DAY), days = new Map<number, number>();
  for (const row of value.slice(-INCIDENT_DAY_LIMIT)) {
    if (!objects(row) || !safeInteger(row.day, today) || row.day <= today - INCIDENT_DAY_LIMIT ||
        !safeInteger(row.count, countLimit) || !row.count) continue;
    days.set(row.day, row.count);
  }
  return [...days].sort(([a], [b]) => a - b).map(([day, count]) => ({ day, count }));
}

export function parseIncidentPreview(value: unknown, scope: IncidentScope, now = Date.now()): IncidentPreview {
  if (!objects(value) || value.version !== 1 || value.scope !== scope || !Array.isArray(value.incidents))
    return emptyIncidentPreview(scope);
  const incidents = value.incidents.slice(0, INCIDENT_GROUP_LIMIT).flatMap((row: unknown): IncidentRecord[] => {
    if (!objects(row)) return [];
    const { build, firstSeen, lastSeen, count, days, ...fields } = row;
    const incident = scope === "desktop" ? parseIncident(fields) : parseRendererIncident(fields);
    if (!incident || !safeInteger(firstSeen, now) || !safeInteger(lastSeen, now) || lastSeen < firstSeen ||
        !safeInteger(count, countLimit) || !count) return [];
    return [{ ...incident, build: incidentBuild(build), firstSeen, lastSeen, count, days: readDays(days, now) }];
  });
  const evictedGroups = safeInteger(value.evictedGroups, countLimit) ? value.evictedGroups : 0;
  return { version: 1, scope, incidents, evictedGroups };
}

export function addIncident(preview: IncidentPreview, value: IncidentEvent, version: string, now = Date.now()): IncidentPreview {
  const event = preview.scope === "desktop" ? parseIncident(value) : parseRendererIncident(value);
  if (!event) return preview;
  const build = incidentBuild(version);
  const correlation = "correlation" in event ? event.correlation : undefined;
  const previous = preview.incidents.find(row => row.build === build && row.code === event.code && row.frame === event.frame &&
    ("correlation" in row ? row.correlation : undefined) === correlation);
  if (previous && correlation) return preview;
  const day = Math.floor(now / MS_PER_DAY);
  const already = previous?.days.find(row => row.day === day)?.count ?? 0;
  const lastSeen = Math.max(previous?.lastSeen ?? now, now);
  const buckets = [...(previous?.days.filter(row => row.day !== day) ?? []), { day, count: Math.min(countLimit, already + 1) }];
  const days = readDays(buckets.sort((a, b) => a.day - b.day), lastSeen);
  const incident: IncidentRecord = { ...event, build, firstSeen: Math.min(previous?.firstSeen ?? now, now), lastSeen,
    count: Math.min(countLimit, (previous?.count ?? 0) + 1), days };
  const incidents = [incident, ...preview.incidents.filter(row => row !== previous)].sort((a, b) => b.lastSeen - a.lastSeen);
  return { ...preview, incidents: incidents.slice(0, INCIDENT_GROUP_LIMIT),
    evictedGroups: Math.min(countLimit, preview.evictedGroups + Math.max(0, incidents.length - INCIDENT_GROUP_LIMIT)) };
}
