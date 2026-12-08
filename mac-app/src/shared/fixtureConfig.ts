import starter from "../../../starter/burst.json" with { type: "json" };
import type { Profile, SettingRow } from "./effort.ts";
import * as fixtures from "./fixtures.ts";

type Layer = Map<string, SettingRow>;
const defaults: Layer = new Map();
const global: Layer = new Map();
const efforts = new Map<string, Layer>();

function effortLayer(effort: string): Layer {
  if (!efforts.has(effort)) efforts.set(effort, new Map());
  return efforts.get(effort)!;
}

function put(layer: Layer, key: string, value: unknown, source: SettingRow["source"]) {
  const [, group, name] = key.split(".");
  const sample = fixtures.settings.find(r => r.key === key);
  const area = sample?.area ?? (group === "profiles" ? `Profile ${name}` : group === "agents" ? `Harness ${name}` : "Burst");
  layer.set(key, { area, key, value, source, problem: sample?.problem ?? "" });
}

for (const [name, fields] of Object.entries(starter.profiles))
  for (const [field, value] of Object.entries(fields)) put(defaults, `burst.profiles.${name}.${field}`, value, "built-in");
put(defaults, "burst.default", starter.default, "built-in");
for (const row of fixtures.settings) {
  const layer = row.source === "effort" ? effortLayer("Demo") : row.source === "global" ? global : defaults;
  layer.set(row.key, row);
}
for (const profile of fixtures.profiles)
  for (const [field, source] of Object.entries(profile.source)) {
    if (field === "default" || (source !== "effort" && source !== "global")) continue;
    put(source === "global" ? global : effortLayer("Demo"), `burst.profiles.${profile.name}.${field}`,
      profile[field as keyof Profile], source);
  }

/** global: only what every effort shares (a new effort's starting point), as `settings --global`. */
export function sampleSettings(effort: string, all = false): SettingRow[] {
  return [...new Map([...defaults, ...global, ...(all ? [] : (efforts.get(effort) ?? []))]).values()];
}

/** Sample settings use the same scope and dotted keys as the CLI, including an optional burst prefix for global writes. */
export function writeSetting(effort: string, key: string, value: unknown, all = false) {
  const layer = all ? global : effortLayer(effort);
  if (all && !key.startsWith("burst.")) key = "burst." + key;
  for (const existing of layer.keys())
    if (existing === key || existing.startsWith(key + ".")) layer.delete(existing);
  const write = (path: string, v: unknown) => {
    if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length) {
      for (const [name, child] of Object.entries(v)) write(`${path}.${name}`, child);
    } else put(layer, path, v, all ? "global" : "effort");
  };
  if (value !== undefined) write(key, value);
}

export function sampleProfiles(effort: string): Profile[] {
  const rows = sampleSettings(effort);
  const settings = new Map(rows.map(r => [r.key, r]));
  const selected = settings.get("burst.default");
  return fixtures.profiles.map(sample => {
    const profile: Profile = { ...sample, default: selected?.value === sample.name, skills: [], source: {} };
    const prefix = `burst.profiles.${sample.name}.`;
    for (const row of rows) {
      if (!row.key.startsWith(prefix)) continue;
      const field = row.key.slice(prefix.length);
      if (Object.hasOwn(profile, field)) Object.assign(profile, { [field]: row.value });
      if (row.source) profile.source[field] = row.source;
    }
    if (selected?.source) profile.source.default = selected.source;
    // Its harness as the CLI resolves it: kind, and the command line with its model and effort filled in.
    const agent = (key: string) => settings.get(`burst.agents.${profile.agent}.${key}`)?.value;
    const flag = (key: string, value: string | null) => (value && typeof agent(key) === "string" ? String(agent(key)).replace(`{${key}}`, value) : "");
    profile.kind = typeof agent("kind") === "string" ? String(agent("kind")) : null;
    profile.command = [String(agent("cmd") ?? profile.agent), flag("model", profile.model), flag("effort", profile.effort)].filter(Boolean).join(" ");
    return profile;
  });
}
