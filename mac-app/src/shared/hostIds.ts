// Efforts and blocks on another host, as this app names them: the host's own id with "@host" after it
// ("main@studio", "block:ab12@studio"), as user@host reads. The app adds the suffix to everything a host answers and
// takes it off everything it asks, so each host's engine only ever sees its own ids and reports itself as "local".
// A local id is never changed: with no hosts configured nothing here runs.
import type { BridgeEvent, EffortHome, EffortSummary, NewEffort, Patch, ProjectConfig } from "./effort.ts";

/** Bridge methods the host router answers itself; an engine's own handlers have none of them. */
export type HostMethod = "hosts" | "hostSet" | "addProject";

/** A connection's name: what follows "@". "local" is this machine and never a connection. */
export const HOST_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const validHostName = (name: unknown): name is string => typeof name === "string" && HOST_NAME.test(name) && name !== "local";

/** One connection, as Settings → Connections shows it. */
export interface HostStatus {
  name: string;
  url: string;
  /**
   * connecting: not answered yet. down: not reachable (error says why). outdated: it answers, with another version.
   * locked: it asks for a bridge password this connection has not got, or has wrong.
   */
  state: "connecting" | "up" | "down" | "outdated" | "locked";
  /** A password is saved for this connection (never the password itself). */
  password?: boolean;
  version: string | null; // the host's Effort version, once it answered
  error: string | null;
  efforts: number; // rows of its portfolio, live or last known
  at: string | null; // ISO time its portfolio was last read
}

const BLOCK = /^block:[\w-]{1,64}$/;
const isBlock = (v: string) => v.length <= 70 && BLOCK.test(v);

export const qualify = (id: string, host: string) => (host === "local" ? id : `${id}@${host}`);
/** `id` without the host's suffix. */
export const bare = (id: string, host: string) => (host !== "local" && id.endsWith(`@${host}`) ? id.slice(0, -host.length - 1) : id);
/** The host whose suffix `id` carries, of those configured; null for a local id. */
export function hostOf(id: unknown, hosts: readonly string[]): string | null {
  if (typeof id !== "string") return null;
  const at = id.lastIndexOf("@");
  if (at < 1) return null;
  const host = id.slice(at + 1);
  return hosts.includes(host) ? host : null;
}

// A project key is JSON.stringify([host, root]) (engine/project.ts): the host is rewritten in place.
const keyPrefix = (host: string) => `[${JSON.stringify(host)},`;
function projectKey(v: string, from: string, to: string): string {
  if (!v.startsWith(keyPrefix(from))) return v;
  try {
    const parsed: unknown = JSON.parse(v);
    return Array.isArray(parsed) && parsed.length === 2 && parsed[0] === from && typeof parsed[1] === "string" ? JSON.stringify([to, parsed[1]]) : v;
  } catch {
    return v;
  }
}

/**
 * `value` as a host answered it, with that host's name on it: every block id, project key and "host", wherever they
 * are. names: also the effort an action, patch or change names (an "effort" key beside no "model": with one it is a
 * harness's effort level, never a name).
 */
function stamp(value: unknown, host: string, names: boolean): unknown {
  if (typeof value === "string") return isBlock(value) ? `${value}@${host}` : projectKey(value, "local", host);
  if (Array.isArray(value)) return value.map((v) => stamp(v, host, names));
  if (!value || typeof value !== "object") return value;
  const from = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(from)) {
    const key = isBlock(k) ? `${k}@${host}` : k;
    if (k === "host" && v === "local") out[key] = host;
    else if (names && k === "effort" && typeof v === "string" && !("model" in from)) out[key] = `${v}@${host}`;
    else out[key] = stamp(v, host, names);
  }
  return out;
}

/** The reverse, for what the app asks of a host: its own ids again, and "local" for itself. */
function strip(value: unknown, host: string): unknown {
  if (typeof value === "string") {
    const id = bare(value, host);
    return id !== value && isBlock(id) ? id : projectKey(value, host, "local");
  }
  if (Array.isArray(value)) return value.map((v) => strip(v, host));
  if (!value || typeof value !== "object") return value;
  const from = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(from)) {
    const key = strip(k, host) as string;
    if (k === "host" && v === host) out[key] = "local";
    else if (k === "effort" && typeof v === "string" && !("model" in from)) out[key] = bare(v, host);
    else out[key] = strip(v, host);
  }
  return out;
}

const named = <T extends { name: string }>(row: T, host: string): T => ({ ...(stamp(row, host, true) as T), name: qualify(row.name, host) });

export const summaryFromHost = (row: EffortSummary, host: string): EffortSummary => named(row, host);
export const homeFromHost = (home: EffortHome, host: string): EffortHome => named(home, host);

/** The arguments that name a host, by method: the app's name for it goes over as "local". */
const HOST_ARG: Record<string, number> = {
  projectConfig: 1, projectConfigUpdate: 2, openProjectLead: 1, addProject: 0,
  // Routing only (the engine's handler takes no such argument): which host's harnesses, models, setup.
  newTargets: 0, profileModels: 1, setupStatus: 1, which: 1, folders: 1,
};

/** The host a call is for: the one its host argument, first argument or any block id names; "local" otherwise. */
export function callHost(method: string, args: readonly unknown[], hosts: readonly string[]): string {
  if (!hosts.length) return "local";
  const at = HOST_ARG[method];
  if (at !== undefined && typeof args[at] === "string" && hosts.includes(args[at])) return args[at];
  const first = hostOf(args[0], hosts);
  if (first) return first;
  if (method === "reviewAction") return "local";
  let found: string | null = null;
  const look = (v: unknown, depth: number) => {
    if (found || depth > 6) return;
    if (typeof v === "string") {
      const host = hostOf(v, hosts);
      if (host && isBlock(bare(v, host))) found = host;
    } else if (Array.isArray(v)) v.forEach((x) => look(x, depth + 1));
    else if (v && typeof v === "object") Object.values(v).forEach((x) => look(x, depth + 1));
  };
  look(args, 0);
  return found ?? "local";
}

/** A call's arguments as `host` takes them. */
export function argsToHost(method: string, args: readonly unknown[], host: string): unknown[] {
  const at = HOST_ARG[method];
  return args.map((arg, i) => {
    if (i === at && arg === host) return "local";
    if (i === 0 && typeof arg === "string") return isBlock(bare(arg, host)) ? bare(arg, host) : projectKey(bare(arg, host), host, "local");
    if (method === "reviewAction" && i === 1 && arg && typeof arg === "object" && !Array.isArray(arg))
      return Object.fromEntries(Object.entries(arg).map(([key, value]) =>
        [key, ["block", "after", "expectedAfter"].includes(key) ? strip(value, host) : value]));
    return strip(arg, host);
  });
}

/** What `host` answered a call, named for this app. */
export function resultFromHost(method: string, value: unknown, host: string): unknown {
  if (value === null || value === undefined) return value;
  switch (method) {
    // Confirmation IDs are opaque host-generated fingerprints.
    case "upkeepPreview":
    case "upkeepApply":
      return value;
    case "portfolio":
      return (value as EffortSummary[]).map((row) => summaryFromHost(row, host));
    case "board":
      return homeFromHost(value as EffortHome, host);
    case "newEffort":
    case "openProjectLead":
    case "addProject":
      return named(value as NewEffort, host);
    case "projectConfig":
    case "projectConfigUpdate": {
      const config = stamp(value, host, false) as ProjectConfig;
      return { ...config, conflicts: config.conflicts?.map((c) => ({ ...c, efforts: c.efforts.map((e) => qualify(e, host)) })) };
    }
    case "burst":
    case "operationLookup":
    case "transcript":
    case "transcriptSlice":
      return stamp(value, host, true);
    default:
      return stamp(value, host, false);
  }
}

/** An event from `host`'s stream, named for this app. */
export function eventFromHost(event: BridgeEvent, host: string): BridgeEvent {
  if (!("patch" in event)) return stamp(event, host, true) as BridgeEvent;
  const p = event.patch;
  if ("summary" in p) return { patch: {
    summary: summaryFromHost(p.summary, host),
    ...(p.boardRevision ? { boardRevision: { ...p.boardRevision, host } } : {}),
  } };
  if ("home" in p) return { patch: {
    effort: qualify(p.effort, host), home: homeFromHost(p.home, host),
    ...(p.revision ? { revision: { ...p.revision, host } } : {}),
  } };
  return { patch: stamp(p, host, true) as Patch };
}
