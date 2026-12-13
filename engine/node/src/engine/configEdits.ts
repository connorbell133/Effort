import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { EngineParams, EngineRequest } from "../shared/engineProtocol.ts";
import { loadBurst, promptInfo, settings, writePrompt, starter } from "./burst.ts";
import { defaults, effortHome, loadConfig, withLock } from "./core.ts";
import { config, note } from "./localCommands.ts";
import { projectConfigUpdate } from "./projectConfig.ts";

type Edit = "settings.set" | "settings.patch" | "settings.unset" | "project.config.update"
  | "prompt.read" | "prompt.write" | "notes.append";

function configured(effort: string) {
  const cfg = loadConfig(effort, { allowPath: false });
  if (!cfg._path) throw Error("Select a configured effort.");
  return cfg;
}

// The local CLI remains the authority for credentials, command templates,
// host trust and arbitrary file paths. Only editor-owned keys cross this API.
function editable(key: string, global: boolean) {
  if (key.split(".").some(part => ["__proto__", "prototype", "constructor"].includes(part))) return false;
  if (!key.startsWith("burst.")) return !global && [
    "theme", "auto_detach", "notify_orchestrator", "nudge_after", "nudge_max", "interval", "pr_poll_seconds",
    "since_days", "merge_ready", "board_window", "dictation_vocabulary",
  ].includes(key);
  if (global && ["burst.model_favorites", "burst.dictation_model"].includes(key)) return true;
  return /^burst\.(?:default|profiles\.[\w-]+(?:\.(?:agent|model|effort|until|place|dir|shared|skills|prompt|proof|plugin|tools|readonly))?|checkout_policy(?:\.[\w-]+)?|texts(?:\.[\w-]+)+)$/.test(key);
}

// Decode native scalar and array settings while preserving literal patch text for string fields.
function decodeSettingValue(key: string, input: string, patch = false): unknown {
  const parts = key.split(".");
  let expected: unknown = key.startsWith("burst.") ? starter : defaults;
  for (const field of key.startsWith("burst.") ? parts.slice(1) : parts) {
    expected = expected && typeof expected === "object" && Object.hasOwn(expected, field)
      ? (expected as Record<string, unknown>)[field] : undefined;
  }
  if (parts[1] === "profiles") {
    if (parts.length !== 4) throw Error("Patch individual profile fields.");
    expected = ["proof", "shared", "readonly"].includes(parts[3]!) ? false : parts[3] === "skills" ? [] : "";
  }
  let value: unknown = input;
  if (!patch || typeof expected !== "string") {
    try { value = JSON.parse(input); } catch { /* A plain string is still a valid string input. */ }
  }
  if (Array.isArray(expected)) {
    if (Array.isArray(value) && value.every(item => typeof item === "string")) return value;
  } else if (expected !== undefined && typeof expected !== "object" && typeof value === typeof expected) return value;
  throw Error("Invalid setting value.");
}

function prompt(effort: string, name: string, text?: string | null) {
  const conf = loadBurst(configured(effort), undefined, { initialize: false });
  const access = () => {
    const directory = join(effortHome, "prompts");
    const target = join(directory, name);
    if ([directory, target].some(path => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()))
      throw Error("Only local prompt files are editable.");
    if (text !== undefined) writePrompt(conf, name, text);
    return promptInfo(conf, name);
  };
  return text === undefined ? access() : withLock(join(effortHome, "prompts.lock"), access);
}

/** The private engine validates the envelope before scheduling this worker. */
export function runWorkflowOperation(op: Edit, params: EngineParams<Edit>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const request = { op, params } as Extract<EngineRequest, { op: Edit }>;
  switch (request.op) {
    case "project.config.update":
      return projectConfigUpdate(configured(request.params.effort), request.params.changes);
    case "prompt.read":
      return prompt(request.params.effort, request.params.name);
    case "prompt.write":
      return prompt(request.params.effort, request.params.name, request.params.text);
    case "notes.append": {
      const { effort, text, requestId } = request.params;
      return JSON.parse(note(configured(effort), { text, json: true }, requestId));
    }
    case "settings.set":
    case "settings.patch":
    case "settings.unset": {
      const { scope, key } = request.params;
      const glob = scope.kind === "global";
      if (!editable(key, glob)) throw Error("This setting is outside the selected scope.");
      const read = () => scope.kind === "global" ? { ...defaults, name: "", session: "" } : configured(scope.effort);
      const cfg = read();
      let value: string | undefined;
      if (request.op === "settings.patch") {
        const fields = request.params.fields;
        if (Object.keys(fields).some(field => !/^[\w-]+$/.test(field) || !editable(key + "." + field, glob)))
          throw Error("Unsupported patch field.");
        const decoded = Object.fromEntries(Object.entries(fields).map(([field, entry]) => [field, decodeSettingValue(key + "." + field, entry, true)]));
        value = JSON.stringify(decoded);
      } else if (request.op === "settings.set") {
        value = request.params.value;
        decodeSettingValue(key, value);
      }
      config(cfg, { glob, key, value, op: request.op.slice("settings.".length) }, true);
      return settings(read(), { initialize: false }).filter(row => row.key === key || row.key.startsWith(key + "."));
    }
  }
}
