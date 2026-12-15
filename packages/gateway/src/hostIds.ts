// Efforts and blocks on another host, as this app names them: the host's own id with "@host" after it
// ("main@studio", "block:ab12@studio"), as user@host reads. The app adds the suffix to everything a host answers and
// takes it off everything it asks, so each host's engine only ever sees its own ids and reports itself as "local".
// A local id is never changed: with no hosts configured nothing here runs.
import type { NamedRow, RoutedEvent, RoutedPatch, RoutedSummary } from "./wireTypes.ts";

/** A connection's name: what follows "@". "local" is this machine and never a connection. */
export const HOST_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const validHostName = (name: unknown): name is string => typeof name === "string" && HOST_NAME.test(name) && name !== "local";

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
export function projectKey(v: string, from: string, to: string): string {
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

export const summaryFromHost = <T extends NamedRow>(row: T, host: string): T => named(row, host);
export const homeFromHost = <T extends NamedRow>(home: T, host: string): T => named(home, host);

/** The arguments that name a host, by method: the app's name for it goes over as "local". */
const HOST_ARG: Record<string, number> = {
  projectConfig: 1, projectConfigUpdate: 2, openProjectLead: 1, addProject: 0,
  // Routing only (the engine's handler takes no such argument): which host's harnesses, models, setup.
  newTargets: 0, profileModels: 1, setupStatus: 1, which: 1, folders: 1,
};

/** The host a call is for: the one its host argument, first argument or any block id names; "local" otherwise. */
export function callHost(method: string, args: readonly unknown[], hosts: readonly string[]): string {
  if (method === "run") {
    const effortHost = hostOf(args[0], hosts);
    const blockHost = hostOf(args[1], hosts);
    if (typeof args[1] === "string" && args[1].includes("@") && !blockHost)
      throw Error("The Run source names an unknown host.");
    if (effortHost !== blockHost) throw Error("The Run effort and block must name the same host.");
    return effortHost ?? "local";
  }
  if (method === "diff") {
    const targetHost = (id: unknown) => {
      if (typeof id !== "string" || !id.includes("@")) return "local";
      const host = hostOf(id, hosts);
      if (!host) throw Error("No connection named " + id.slice(id.lastIndexOf("@") + 1) + ".");
      return host;
    };
    const host = targetHost(args[0]);
    if (host !== targetHost(args[1])) throw Error("The diff names more than one host.");
    return host;
  }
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
  if (method === "run" || method === "runReceipt")
    return args.map((arg, index) => index < 2 && typeof arg === "string" ? bare(arg, host) : arg);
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
    case "run": {
      return typeof value === "string" && isBlock(value) ? qualify(value, host) : value;
    }
    case "runReceipt": {
      const receipt = value as { status?: string; value?: { block?: string } };
      if (receipt.status !== "done") return value;
      if (typeof receipt.value?.block !== "string" || !isBlock(receipt.value.block)) return null;
      return { ...receipt, value: { ...receipt.value, block: qualify(receipt.value.block, host) } };
    }
    // Confirmation IDs are opaque host-generated fingerprints.
    case "upkeepPreview":
    case "upkeepApply":
      return value;
    case "diff": {
      // A filename, branch or patch can resemble an identifier. Qualify only the project key.
      const diff = value as { jj?: { projectKey: string } };
      return typeof diff.jj?.projectKey === "string"
        ? { ...diff, jj: { ...diff.jj, projectKey: projectKey(diff.jj.projectKey, "local", host) } }
        : value;
    }
    case "portfolio":
      return (value as RoutedSummary[]).map((row) => summaryFromHost(row, host));
    case "board":
      return homeFromHost(value as NamedRow, host);
    case "newEffort":
    case "openProjectLead":
    case "addProject":
      return named(value as NamedRow, host);
    case "projectConfig":
    case "projectConfigUpdate": {
      const config = stamp(value, host, false) as { conflicts?: { efforts: string[] }[] };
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
export function eventFromHost<T extends RoutedEvent>(event: T, host: string): T {
  if (!("patch" in event)) return stamp(event, host, true) as T;
  const p = event.patch;
  if ("summary" in p) return { patch: {
    summary: summaryFromHost(p.summary, host),
    ...(p.boardRevision ? { boardRevision: { ...p.boardRevision, host } } : {}),
  } } as T;
  if ("home" in p) return { patch: {
    effort: qualify(p.effort, host), home: homeFromHost(p.home, host),
    ...(p.revision ? { revision: { ...p.revision, host } } : {}),
  } } as T;
  return { patch: stamp(p, host, true) as RoutedPatch } as T;
}
