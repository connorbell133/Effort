import { BadRequest } from "./badRequest.ts";
import { hostOf, projectKey, qualify, resultFromHost, validHostName } from "./hostIds.ts";
import type { BridgeMethod } from "./namedMethods.ts";
import { NotFoundError } from "./notFound.ts";

type HostArgument = "effort" | "block";
export type BlockReadTarget = string | { block: string; effort: string };
type Route = {
  min: number;
  max: number;
  first?: HostArgument;
  host?: number;
  extra?: "burst" | "send" | "history" | "newEffort";
};

const effortRead = { min: 1, max: 1, first: "effort" } as const;
const writes = {
  burst: { min: 2, max: 2, first: "effort", extra: "burst" },
  send: { min: 3, max: 4, first: "effort", extra: "send" },
  upkeepApply: { min: 3, max: 5, first: "effort" },
  closeBlock: { min: 2, max: 2, first: "effort" },
  addNote: { min: 2, max: 3, first: "effort" },
  configSet: { min: 3, max: 4, first: "effort" },
  configPatch: { min: 3, max: 4, first: "effort" },
  configUnset: { min: 2, max: 3, first: "effort" },
  projectConfigUpdate: { min: 2, max: 4, first: "effort", host: 2 },
  promptSet: { min: 3, max: 3, first: "effort" },
  init: effortRead,
  newEffort: { min: 1, max: 1, extra: "newEffort" },
  openProjectLead: { min: 2, max: 5, first: "effort", host: 1 },
} as const satisfies Record<string, Route>;

const routes = {
  ...writes,
  portfolio: { min: 0, max: 0 },
  hosts: { min: 0, max: 0 },
  board: effortRead,
  archived: effortRead,
  handoff: effortRead,
  profiles: effortRead,
  notes: effortRead,
  settings: { min: 1, max: 2, first: "effort" },
  projectConfig: { min: 1, max: 2, first: "effort", host: 1 },
  inspectProject: effortRead,
  prompt: { min: 2, max: 2, first: "effort" },
  capture: { min: 1, max: 1, first: "block" },
  transcriptSlice: { min: 1, max: 2, first: "block", extra: "history" },
  poll: { min: 0, max: 1, first: "effort" },
  operationLookup: { min: 2, max: 2, first: "effort" },
  burstCheck: { min: 1, max: 2, first: "effort", extra: "burst" },
  upkeepPreview: { min: 2, max: 4, first: "effort" },
  sweep: { min: 2, max: 3, first: "effort" },
  retire: { min: 2, max: 2, first: "effort" },
  closeEffort: { min: 2, max: 2, first: "effort" },
  projectProvider: effortRead,
  leadBinding: { min: 3, max: 3, first: "effort" },
  setupStatus: { min: 0, max: 2, host: 1 },
} as const satisfies Record<string, Route>;

/**
 * The named bridge methods a browser on this gateway cannot call, on purpose. The gateway's /bridge leaves them out,
 * so the shared UI sees `api.x` undefined and hides or explains the feature: each is optional in the UI's Bridge type
 * (the desktop app checks that at compile time, browserBridgeTypes.ts). Every other named method has a route above
 * (see the test).
 */
const unsupported = [
  // The desktop app's own Keychain, terminal and Rex windows.
  "openSetupTerminal", "saveLinearKey", "removeLinearKey", "openInRex",
  // Files, uploads and diffs on the host's disk.
  "upload", "file", "findFiles", "readFile", "diff", "toolImage",
  // Live terminal control and approvals.
  "live", "key", "answerPrompt", "approve", "run", "session", "transcript",
  // Harness and model catalogues, switching and favourites.
  "commands", "models", "switchTargets", "switchHarness", "switchCheck", "profileModels", "newTargets", "favorites",
  "favorite", "which",
  // Review, checkout and maintenance actions.
  "reviewAction", "doctor", "checkoutActions", "checkoutAction", "reopen",
  // Speech to text runs in the desktop app on the host.
  "dictate", "dictation", "dictationModels",
  // Host administration.
  "hostSet", "addProject", "folders",
] as const satisfies readonly BridgeMethod[];
export type BrowserUnsupportedMethod = (typeof unsupported)[number];
export const browserUnsupported: ReadonlySet<BridgeMethod> = new Set<BridgeMethod>(unsupported);

export type BrowserMethod = keyof typeof routes;

export function isBrowserMethod(name: string): name is BrowserMethod {
  return Object.hasOwn(routes, name);
}

export const isBrowserWrite = (name: BrowserMethod): boolean => Object.hasOwn(writes, name);

const localOnly = new Set<BrowserMethod>(["newEffort", "init", "projectConfig", "projectConfigUpdate", "inspectProject", "openProjectLead",
  "projectProvider", "leadBinding", "setupStatus"]);
export const canForwardBrowserCall = (name: BrowserMethod): boolean => !localOnly.has(name);
/** For /bridge/info: what a browser may call for this host only, so its UI offers no such action on a connection. */
export const browserLocalOnly: readonly BrowserMethod[] = [...localOnly];

export function isGlobalBrowserEdit(method: BrowserMethod, args: readonly unknown[]): boolean {
  if (method === "configUnset") return args[2] === true;
  return (method === "configSet" || method === "configPatch") && args[3] === true;
}

const effortId = /^[^/\\\-\0][^/\\\0]*$/;
const blockId = /^block:[\w-]{1,64}$/;
const requestKey = /^[a-z0-9_-]{1,128}$/i;
const fingerprint = /^[a-f0-9]{64}$/;
const burstFields = ["profile", "repo", "dir", "base", "name", "parent", "after", "skills", "without", "task", "requestId"];
const historyFields = ["log", "rev", "before", "start", "limit", "continuity"];
const prototypeFields = ["__proto__", "constructor", "prototype"];

/** Arguments of the wrong shape: the caller's mistake, answered 400 (EFT-332). */
const invalid = (method: string) => new BadRequest("Invalid parameters for " + method + ".");

function record(value: unknown, method: string, fields?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(method);
  const entries = Object.keys(value);
  if (entries.some(name => prototypeFields.includes(name) || fields && !fields.includes(name))) throw invalid(method);
  return value as Record<string, unknown>;
}

function text(value: unknown, method: string): asserts value is string {
  if (typeof value !== "string" || value.includes("\0")) throw invalid(method);
}

function requestId(value: unknown, method: string) {
  if (typeof value !== "string" || !requestKey.test(value)) throw invalid(method);
}

function upkeepSkip(value: unknown, method: string) {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > 2000) throw invalid(method);
  for (const path of value) {
    text(path, method);
    if (path.length > 4096) throw invalid(method);
  }
}

function upkeepSelections(value: unknown, method: string) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 2000)
    throw new BadRequest("Confirm a current cleanup preview before applying it.");
  const ids = new Set<string>();
  for (const item of value) {
    const selection = record(item, method, ["id", "fingerprint"]);
    const { id, fingerprint: confirmation } = selection;
    if (typeof id !== "string" || !fingerprint.test(id) || ids.has(id)
        || typeof confirmation !== "string" || !fingerprint.test(confirmation)) throw invalid(method);
    ids.add(id);
  }
}

export function browserCall(method: BrowserMethod, raw: readonly unknown[], hosts: readonly string[]) {
  const route: Route = routes[method];
  if (raw.length < route.min || raw.length > route.max) throw invalid(method);
  const args = [...raw];
  let host = "local";
  let scopeEstablished = false;

  function select(next: string) {
    if ((scopeEstablished || host !== "local") && host !== next) throw new BadRequest("The operation names more than one host.");
    host = next;
  }

  function identity(raw: unknown, kind: HostArgument, unqualifiedHost?: "local"): string {
    const matches = kind === "block" ? blockId : effortId;
    text(raw, method);
    let value: string = raw;
    const at = value.lastIndexOf("@");
    const suffix = at < 0 ? "" : value.slice(at + 1);
    const candidate = hostOf(value, hosts);
    if (candidate) {
      select(candidate);
      value = value.slice(0, at);
    } else if (validHostName(suffix) || suffix === "local") {
      throw new NotFoundError("No connection named " + suffix + ".");
    }
    if (!matches.test(value)) throw invalid(method);
    if (!candidate && unqualifiedHost) select(unqualifiedHost);
    return value;
  }

  if (route.host !== undefined && args[route.host] !== undefined) {
    const requested = args[route.host];
    text(requested, method);
    if (requested !== "local") {
      if (!hosts.includes(requested)) throw new NotFoundError("No connection named " + requested + ".");
      select(requested);
      args[route.host] = "local";
    }
  }
  const legacyGlobal = method === "settings" && args[1] === true
    || (method === "configSet" || method === "configPatch") && args[3] === true
    || method === "configUnset" && args[2] === true;
  if ((method === "capture" || method === "transcriptSlice") && typeof args[0] !== "string") {
    const target = record(args[0], method, ["block", "effort"]);
    const block = identity(target.block, "block", "local");
    scopeEstablished = true;
    args[0] = { block, effort: identity(target.effort, "effort", "local") };
  } else if (route.first && args[0] !== undefined && !(legacyGlobal && args[0] === ""))
    args[0] = identity(args[0], route.first);
  scopeEstablished = true;
  if (host !== "local" && !canForwardBrowserCall(method)) throw new BadRequest("This operation is available on the local host.");

  if (route.extra === "send") {
    args[1] = identity(args[1], "block");
    text(args[2], method);
    if (args[3] !== undefined && args[3] !== null) {
      const binding = record(args[3], method, ["effort", "block", "project", "kind", "session", "terminal"]);
      const effort = identity(binding.effort, "effort");
      const block = identity(binding.block, "block");
      if (effort !== args[0] || block !== args[1]) throw invalid(method);
      text(binding.project, method);
      if (binding.kind === "opencode") {
        if ("session" in binding || "terminal" in binding) throw invalid(method);
      } else {
        if (binding.kind !== "claude" && binding.kind !== "codex") throw invalid(method);
        text(binding.session, method);
        if (binding.terminal !== undefined && !(binding.kind === "codex" && binding.terminal === true)) throw invalid(method);
      }
      args[3] = { ...binding, effort, block, project: projectKey(binding.project, host, "local") };
    }
  } else if (route.extra === "burst") {
    if (args[1] !== undefined) {
      const options = { ...record(args[1], method, burstFields) };
      if (method === "burst") text(options.task, method);
      else if (options.task !== undefined) text(options.task, method);
      for (const key of ["profile", "repo", "dir", "base", "name"]) {
        if (options[key] !== undefined) text(options[key], method);
      }
      if (options.parent !== undefined) options.parent = identity(options.parent, "block");
      if (options.after !== undefined) {
        text(options.after, method);
        options.after = identity(options.after, options.after.startsWith("block:") ? "block" : "effort");
      }
      for (const key of ["skills", "without"]) {
        const values = options[key];
        if (values === undefined) continue;
        if (!Array.isArray(values)) throw invalid(method);
        for (const value of values) text(value, method);
      }
      if (options.requestId !== undefined) requestId(options.requestId, method);
      args[1] = options;
    }
  } else if (route.extra === "history" && args[1] !== undefined) {
    const query = record(args[1], method, historyFields);
    if (query.continuity !== undefined) record(query.continuity, method, ["history", "offset", "digest"]);
  } else if (route.extra === "newEffort") {
    const options = record(args[0], method, ["name", "dir", "agent", "model", "effort", "requestId"]);
    for (const key of ["name", "dir"]) text(options[key], method);
    for (const key of ["agent", "model", "effort"]) if (options[key] !== undefined) text(options[key], method);
    if (options.requestId !== undefined) requestId(options.requestId, method);
  }

  switch (method) {
    case "upkeepPreview":
    case "upkeepApply": {
      if (args[1] !== "retire" && args[1] !== "sweep" && args[1] !== "close") throw invalid(method);
      const apply = method === "upkeepApply";
      if (apply) upkeepSelections(args[2], method);
      const skip = apply ? 3 : 2;
      upkeepSkip(args[skip], method);
      if (args.length > skip + 1) { // exactly this block, not every finished one
        if (args[1] !== "retire") throw invalid(method);
        args[skip + 1] = identity(args[skip + 1], "block");
      }
      break;
    }
    case "sweep":
    case "retire":
    case "closeEffort":
      if (args[1] !== true) throw new BadRequest("Refresh Effort and confirm a new cleanup preview before applying it.");
      if (method === "sweep") upkeepSkip(args[2], method);
      break;
    case "closeBlock":
      args[1] = identity(args[1], "block");
      break;
    case "operationLookup":
      requestId(args[1], method);
      break;
    case "addNote":
      text(args[1], method);
      if (args[2] !== undefined) requestId(args[2], method);
      break;
    case "settings":
      if (args[1] !== undefined && typeof args[1] !== "boolean") throw invalid(method);
      break;
    case "configSet":
    case "configPatch":
    case "configUnset":
      text(args[1], method);
      if (method === "configSet") text(args[2], method);
      if (method === "configPatch") for (const value of Object.values(record(args[2], method))) text(value, method);
      const glob = args[method === "configUnset" ? 2 : 3];
      if (glob !== undefined && typeof glob !== "boolean") throw invalid(method);
      if (glob && host !== "local") throw new BadRequest("Change global settings on the host you are using.");
      break;
    case "projectConfigUpdate":
      for (const value of Object.values(record(args[1], method))) if (value !== null) text(value, method);
      if (args[3] !== undefined) text(args[3], method);
      break;
    case "prompt":
    case "promptSet":
      text(args[1], method);
      if (method === "promptSet" && args[2] !== null) text(args[2], method);
      break;
    case "leadBinding":
      args[1] = identity(args[1], "block");
      text(args[2], method);
      break;
    case "setupStatus":
      if (args[0] !== undefined && typeof args[0] !== "boolean") throw invalid(method);
      break;
    case "openProjectLead":
      if (args[2] !== undefined && args[2] !== null) text(args[2], method);
      if (args[3] !== undefined) text(args[3], method);
      if (args[4] !== undefined) requestId(args[4], method);
      break;
  }

  return { host, args };
}

/** Forward browser results without rewriting terminal, transcript, or note text. */
export function browserResult(method: string, value: unknown, host: string): unknown {
  if (method === "capture" || method === "notes" || method === "addNote" || method === "prompt") return value;
  if (method === "transcriptSlice" && value && typeof value === "object") {
    const slice = value as { binding?: { block?: unknown } };
    const binding = slice.binding;
    return typeof binding?.block === "string"
      ? { ...slice, binding: { ...binding, block: qualify(binding.block, host) } }
      : value;
  }
  return resultFromHost(method, value, host);
}
