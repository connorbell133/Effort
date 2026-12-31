import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import {
  configFiles,
  effortHome,
  engineResources,
  loadConfig,
  rawBlocks,
  readJson,
  effortSessionId,
  withLock,
  writeJson,
  type Bag,
} from "./core.ts";
import { topLevel } from "./gitinfo.ts";
import { projectOf, projectPath } from "./project.ts";
import type { ProjectConfig } from "../shared/effort.ts";
import { PROFILE_FIELDS, settingProblem } from "../shared/settingsSchema.ts";
import { burstValueProblem, configNameProblem, UNSAFE_CONFIG_KEYS } from "../shared/configRules.ts";
import { safePattern, type Bootstrap } from "./checkoutRuntime.ts";
import { folderPath, hasProjectSetupProblems, projectSetup, projectSetupProblemText } from "../shared/projectSetupRules.ts";

/** The keys the Project setup form saves together, and that setup_revision covers. */
const setupKeys = ["name", "folders", "linear_projects"] as const;
/**
 * A save based on an older setup than the one stored. The client sent the setup_revision its form loaded, and another
 * save has replaced that setup since: storing this one would silently undo the other (EFT-290).
 */
export const STALE_SETUP =
  "Project setup was changed elsewhere after this form loaded. Load the saved setup, then make your change again.";
/** Which saved setup a form was based on: name, folders and Linear projects, nothing else the project file holds. */
export const setupRevision = (config: Pick<ProjectConfig, (typeof setupKeys)[number]>) =>
  createHash("sha256").update(JSON.stringify(setupKeys.map(key => config[key]))).digest("hex").slice(0, 16);

const object = (v: unknown): v is Bag => !!v && typeof v === "object" && !Array.isArray(v);
const directory = join(effortHome, "projects");
const pathOf = (key: string) => join(directory, createHash("sha256").update(key).digest("hex") + ".json");
const unsafeKeys = UNSAFE_CONFIG_KEYS;
// A project profile takes the typed fields only: a harness flag of your own stays in global or effort settings.
const profileFields = new Set(Object.keys(PROFILE_FIELDS));
type Resolution = {
  records?: Bag[];
  members?: Bag[];
  identities: Map<string, ReturnType<typeof projectOf>>;
  configs: Map<string, ProjectConfig>;
  observed?: ObservedBlocks;
};
/** An effort's live blocks as the owner last saw them: none without a Rex session, undefined when only Rex can say. */
type ObservedBlocks = (cfg: Bag) => Bag[] | undefined;
const resolution = new AsyncLocalStorage<Resolution>();

/**
 * One command/poll sees one resolution snapshot; no stale process-wide config cache. The owner passes what it observes:
 * each effort's resolution looks at every other effort, and asking Rex for each one made N efforts cost N² Rex calls.
 */
export function withProjectResolution<T>(fn: () => T, observed?: ObservedBlocks): T {
  return resolution.getStore() ? fn() : resolution.run({ identities: new Map(), configs: new Map(), observed }, fn);
}

export function invalidateResolution() {
  const cache = resolution.getStore();
  if (!cache) return;
  cache.records = undefined;
  cache.identities.clear();
  cache.configs.clear();
}

export function projectFiles(): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter(f => f.endsWith(".json")).sort().map(f => join(directory, f));
}

function stored(): Bag[] {
  const cache = resolution.getStore();
  if (cache?.records) return cache.records;
  const records = projectFiles().map(f => readJson(f));
  if (cache) cache.records = records;
  return records;
}

export class AmbiguousProject extends Error {}

function jjWorkspace(path: string) {
  const top = topLevel(path);
  return top && statSync(join(top, ".jj"), { throwIfNoEntry: false })?.isDirectory() ? top : null;
}

/** The named config often has no checkout. Read the actual orchestrator cwd, never this process's cwd. */
export function projectIdentity(
  cfg: Bag, blocks?: Bag[],
  readBlocks = () => resolution.getStore()?.observed?.(cfg) ?? rawBlocks(effortSessionId(cfg), cfg),
) {
  const cache = resolution.getStore();
  const cacheKey = JSON.stringify([cfg.project, cfg.checkout, cfg.orchestrator, cfg.session]);
  if (!blocks && cache?.identities.has(cacheKey)) return cache.identities.get(cacheKey)!;
  let sourceBlocks = blocks;
  let project = projectOf(cfg, sourceBlocks);
  if (!project && !blocks && cfg.orchestrator && cfg.session) {
    try {
      const live = readBlocks();
      sourceBlocks = live.map(b => ({
        ...b,
        role: b.name === cfg.orchestrator ? "orchestrator" : "",
      }));
      project = projectOf(cfg, sourceBlocks);
    } catch {
      /* Offline legacy efforts have unknown ownership until their session is available. */
    }
  }
  if (!project) {
    cache?.identities.set(cacheKey, null);
    return null;
  }
  const cwd = projectPath(cfg, sourceBlocks);
  const top = project.host === "local" ? jjWorkspace(cwd) : null;
  const sharesProject = (path: string) => projectOf({ project: { host: project.host, root: path } })?.key === project.key;
  let matches = stored().filter(saved => saved.host === project.host && (
    saved.key === project.key || saved.folders?.some((f: Bag) => sharesProject(f.path)) ||
    (top && jjWorkspace(saved.root) && sharesProject(saved.root))
  ));
  if (matches.length > 1 && top) {
    // Before jj discovery, each workspace or nested folder could own separate saved settings.
    for (let path = realpathSync(cwd); ; path = dirname(path)) {
      const original = matches.filter(saved => saved.root === path || saved.folders?.some((f: Bag) => f.path === path));
      if (original.length) {
        matches = original;
        break;
      }
      if (path === top || path === dirname(path)) break;
    }
  }
  if (matches.length > 1) throw new AmbiguousProject("Project folder belongs to multiple projects: " + cwd);
  const saved = matches[0];
  const result = saved ? { key: saved.key, host: saved.host, root: saved.root, name: saved.name } : project;
  cache?.identities.set(cacheKey, result);
  return result;
}

/** Only the owning local project's explicit preference applies to this block's workspace. */
export function jjDiffProject(cfg: Bag, blocks: Bag[], cwd: string) {
  return withProjectResolution(() => {
    const owner = projectIdentity(cfg, blocks);
    if (owner?.host !== "local" || projectIdentity({ project: { host: "local", root: cwd } })?.key !== owner.key) return null;
    const path = pathOf(owner.key);
    return { projectKey: owner.key, enabled: existsSync(path) && readJson(path).jj_enabled === true };
  });
}

function flat(value: Bag, prefix = "", out: Bag = {}): Bag {
  for (const [key, child] of Object.entries(value)) {
    if (unsafeKeys.includes(key)) continue;
    const path = prefix ? prefix + "." + key : key;
    if (object(child) && Object.keys(child).length) flat(child, path, out);
    else out[path] = child;
  }
  return out;
}

function put(data: Bag, key: string, value: unknown) {
  const parts = key.split(".");
  let node = data;
  const parents = [node];
  for (const part of parts.slice(0, -1)) {
    node[part] ??= {};
    if (!object(node[part])) throw Error("Not an object: " + key);
    node = node[part];
    parents.push(node);
  }
  if (value === undefined) {
    delete node[parts.at(-1)!];
    for (let i = parents.length - 1; i > 0 && !Object.keys(parents[i]!).length; i--) {
      delete parents[i - 1]![parts[i - 1]!];
    }
  } else node[parts.at(-1)!] = value;
}

export const projectOwnedKey = (key: string) =>
  key === "burst.default" || key === "burst.profiles" || key.startsWith("burst.profiles.");
/** The project's Checkout policy: set on the project itself, never promoted from a member effort. */
export const projectPolicyKey = (key: string) => key === "burst.checkout_policy" || key.startsWith("burst.checkout_policy.");
/** checkout_policy.max_checkouts: a whole number 0 or more, 0 for no cap. -1, 1.5 and 1e20 are refused, not read as "no cap". */
// The max_checkouts rule lives in the settings schema with every other key's; these names stay for their importers.
export { CHECKOUT_CAP_RULE, validCheckoutCap } from "../shared/settingsSchema.ts";

/** The local projects with a saved setup, whether or not an effort still belongs to them. */
export const savedLocalProjects = (): Bag[] => stored().filter(saved => saved.host === "local");
type HeldValue = { effort: string; key: string; value: unknown };
/** The project-owned settings (burst.default, burst.profiles.*) in one resolved or saved burst config, by dotted key. */
export const projectOwnedValues = (burst: Bag | undefined): Bag =>
  Object.fromEntries(Object.entries(flat(burst ?? {}, "burst")).filter(([key]) => projectOwnedKey(key)));
const heldValues = (member: Bag): HeldValue[] => Object.entries(projectOwnedValues(member.burst))
  .map(([key, value]) => ({ effort: member.name ?? member.session ?? "current", key, value }));

/**
 * The project-owned burst values (burst.default, burst.profiles.*) that the efforts of this project still hold in their
 * own files, from before profiles moved to the project. projectConfig promotes them while the project has not set
 * the key itself.
 */
function memberProjectValues(cfg: Bag, identity: { key: string }): HeldValue[] {
  const cache = resolution.getStore();
  const members = [...(cache?.members ?? configFiles().sort().map(file => loadConfig(file)))];
  if (cache) cache.members = [...members];
  if (!members.some(member => member._path === cfg._path)) members.push(cfg);
  const values: HeldValue[] = [];
  for (const member of members) {
    if (!member._path || member._path !== cfg._path) {
      try {
        if (projectIdentity(member)?.key !== identity.key) continue;
      } catch (e) {
        if (e instanceof AmbiguousProject) continue;
        throw e;
      }
    }
    values.push(...heldValues(member));
  }
  return values;
}

/** Whether one of the project's legacy_resolved keys is this key or a parent of it. */
const retiredBy = (resolved: unknown, key: string) =>
  Array.isArray(resolved) && resolved.some((prefix: string) => key === prefix || key.startsWith(prefix + "."));

export function projectConfig(cfg: Bag, identity = projectIdentity(cfg), includeLegacyFields = false): ProjectConfig {
  if (!identity) throw Error("This effort has no known project checkout");
  const cache = resolution.getStore();
  const cacheKey = identity.key + ":" + includeLegacyFields;
  if (cache?.configs.has(cacheKey)) return structuredClone(cache.configs.get(cacheKey)!);
  const result = resolveProjectConfig(identity, memberProjectValues(cfg, identity), includeLegacyFields);
  cache?.configs.set(cacheKey, structuredClone(result));
  return result;
}

type Identity = NonNullable<ReturnType<typeof projectIdentity>>;
/** What loadBurst would read for the project if exactly these efforts belonged to it. */
export const projectConfigWith = (identity: Identity, members: Bag[]): ProjectConfig =>
  resolveProjectConfig(identity, members.flatMap(heldValues), true);

function resolveProjectConfig(identity: Identity, held: HeldValue[], includeLegacyFields: boolean): ProjectConfig {
  const saved = existsSync(pathOf(identity.key)) ? readJson(pathOf(identity.key)) : {};
  if (Object.keys(saved).length) validate(saved);
  const result: ProjectConfig = {
    ...identity,
    jj_enabled: saved.jj_enabled === true,
    name: saved.name ?? identity.name,
    folders: saved.folders ?? [{ path: identity.root }],
    burst: {},
    linear_projects: saved.linear_projects ?? [],
    conflicts: [],
    ...(saved.bootstrap ? { bootstrap: saved.bootstrap } : {}),
  };
  result.setup_revision = setupRevision(result);
  const candidates = new Map<string, Bag[]>();
  const overrides = flat(saved.burst ?? {}, "burst");
  for (const { effort, key, value } of held) {
    if (retiredBy(saved.legacy_resolved, key)) continue;
    const parts = key.split(".");
    const [, group, name, field] = parts;
    if (group === "profiles") {
      if (!name || ["orchestrator", "project_lead"].includes(name)) continue;
      if (!includeLegacyFields && (parts.length !== 4 || !profileFields.has(field!))) continue;
    }
    const entries = candidates.get(key) ?? [];
    entries.push({ effort, value });
    candidates.set(key, entries);
  }
  for (const [key, entries] of [...candidates].sort(([a], [b]) => a.localeCompare(b))) {
    if (Object.hasOwn(overrides, key)) continue;
    if (entries.every(entry => JSON.stringify(entry.value) === JSON.stringify(entries[0]!.value))) {
      put(result, key, entries[0]!.value);
    } else result.conflicts.push({ key, efforts: entries.map(entry => entry.effort).sort() });
  }
  for (const [key, value] of Object.entries(overrides)) put(result, key, value);
  return result;
}

function validate(data: Bag) {
  if (data.jj_enabled !== undefined && typeof data.jj_enabled !== "boolean") throw Error("jj_enabled: expected boolean");
  if (typeof data.name !== "string" || !data.name.trim() || data.name.length > 128) {
    throw Error("name: expected 1-128 characters");
  }
  if (!Array.isArray(data.folders) || !data.folders.length) {
    throw Error("folders: at least one context folder is required");
  }
  for (const folder of data.folders) {
    if (!object(folder) || Object.keys(folder).some(key => !["path", "repo", "prefixes"].includes(key))) {
      throw Error("folders: expected path, optional repo and prefixes");
    }
    if (typeof folder.path !== "string" || !isAbsolute(folder.path)) throw Error("folders: expected absolute path");
    if (folder.repo !== undefined && (typeof folder.repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(folder.repo))) {
      throw Error("repo: expected owner/repo");
    }
    if (folder.prefixes !== undefined) {
      const valid = Array.isArray(folder.prefixes) && folder.prefixes.every((prefix: unknown) =>
        typeof prefix === "string" && /^[A-Z][A-Z0-9]*(?:-\d+)?$/.test(prefix),
      );
      if (!valid) throw Error("prefixes: expected Linear team keys or ticket identifiers");
    }
  }
  if (!Array.isArray(data.linear_projects)) throw Error("linear_projects: expected an array");
  for (const mapping of data.linear_projects) {
    if (!object(mapping) || Object.keys(mapping).some(key => !["id", "name"].includes(key))) {
      throw Error("linear_projects: expected project id and optional name");
    }
    if (typeof mapping.id !== "string" || !/^[\w-]+$/.test(mapping.id)) throw Error("linear_projects: invalid project id");
    if (mapping.name !== undefined && typeof mapping.name !== "string") throw Error("linear_projects: invalid name");
  }
  if (data.bootstrap !== undefined) {
    const b = data.bootstrap;
    if (!object(b) || Object.keys(b).some(key => !["copy", "setup"].includes(key))) throw Error("bootstrap: expected copy and setup");
    if (b.copy !== undefined && (!Array.isArray(b.copy) || !b.copy.every(safePattern)))
      throw Error("bootstrap.copy: expected paths or globs inside the checkout");
    if (b.setup !== undefined && typeof b.setup !== "string") throw Error("bootstrap.setup: expected a shell command");
  }
  if (!object(data.burst) || Object.keys(data.burst).some(key => !["default", "profiles", "checkout_policy"].includes(key))) {
    throw Error("unsupported project burst setting");
  }
  if (data.burst.checkout_policy !== undefined) {
    if (!object(data.burst.checkout_policy)) throw Error("checkout_policy: expected an object");
    for (const [key, value] of Object.entries(data.burst.checkout_policy)) {
      const problem = settingProblem("global", "checkout_policy." + key, value);
      if (problem) throw Error("invalid checkout_policy field: " + problem);
    }
  }
  if (data.burst.default !== undefined && typeof data.burst.default !== "string") throw Error("default: expected profile name");
  if (data.burst.profiles !== undefined && !object(data.burst.profiles)) throw Error("profiles: expected an object");
  for (const [name, profile] of Object.entries(data.burst.profiles ?? {})) {
    const reserved = ["orchestrator", "project_lead", ...unsafeKeys].includes(name);
    if (!/^[\w-]+$/.test(name) || reserved || !object(profile)) throw Error("invalid burst profile: " + name);
    for (const [key, value] of Object.entries(profile)) {
      if (!profileFields.has(key)) throw Error("unsupported profile field: " + key);
      const problem = settingProblem("global", `profiles.${name}.${key}`, value);
      if (problem) throw Error("invalid profile field: " + problem);
    }
  }
}

/**
 * The profile names that already exist at a layer a project profile overrides: the project itself, this effort, any
 * member effort whose legacy profiles the project promotes, burst.json or the built-in starter. A name saved before the
 * name rule is not a new name (PR 280 review).
 */
function knownProfiles(data: Bag, cfg: Bag, identity: { key: string }): string[] {
  const names = (layer: unknown) => object(layer) && object(layer.profiles) ? Object.keys(layer.profiles) : [];
  const file = (path: string) => { try { return existsSync(path) ? readJson(path) : null; } catch { return null; } };
  const members = memberProjectValues(cfg, identity).flatMap(({ key }) => /^burst\.profiles\.([^.]+)/.exec(key)?.[1] ?? []);
  return [...new Set([data.burst, cfg.burst, file(join(effortHome, "burst.json")), file(join(engineResources, "starter", "burst.json"))]
    .flatMap(names).concat(members))];
}

/**
 * Applies dotted-key changes to the project file under the projects lock. `setupRevision`, when given, is the
 * setup_revision the caller's form loaded: a different stored setup refuses the save rather than overwrite it. Name,
 * folders and Linear projects, when changed, are normalised and checked by the shared projectSetupRules, so the file
 * holds what the form shows, and new local folders must exist.
 */
export function projectConfigUpdate(cfg: Bag, changes: Record<string, string | null>, setupRevisionSeen?: string): ProjectConfig {
  if (!object(changes) || !Object.keys(changes).length) throw Error("expected project changes");
  return withLock(join(effortHome, "projects.lock"), () => {
    // Another writer may have changed folder ownership before this lock was acquired.
    invalidateResolution();
    const current = projectConfig(cfg);
    if (setupRevisionSeen !== undefined && setupRevisionSeen !== current.setup_revision) throw Error(STALE_SETUP);
    const path = pathOf(current.key);
    const data: Bag = existsSync(path) ? readJson(path) : { ...current, burst: {} };
    delete data.conflicts;
    delete data.setup_revision;
    for (const [key, raw] of Object.entries(changes)) {
      if (!["name", "folders", "linear_projects", "jj_enabled", "bootstrap", "bootstrap.copy", "bootstrap.setup"].includes(key) && !projectOwnedKey(key) && !projectPolicyKey(key)) {
        throw Error("unsupported project key: " + key);
      }
      if (raw !== null && typeof raw !== "string") throw Error("expected config string or null");
      let value: unknown = raw;
      if (raw === null) value = undefined;
      else {
        try { value = JSON.parse(raw); } catch { /* plain config string */ }
        // A name is text: "2027" or "true" is that name, not a number or a boolean the name check then refuses.
        if (key === "name" && typeof value !== "string") value = raw;
      }
      // A new profile's name is checked by the profile rule first, so its refusal names the rule, not the key. A profile
      // saved before the rule keeps working: only a name this change brings is judged, the one in its key or each name
      // of a whole `burst.profiles` map, and the names of one map must differ from each other too (PR 298 review).
      const profile = /^burst\.profiles\.([^.]*)/.exec(key)?.[1];
      const brought = value === undefined ? [] : profile !== undefined ? [profile]
        : key === "burst.profiles" && object(value) ? Object.keys(value) : [];
      const known = brought.length ? knownProfiles(data, cfg, current) : [];
      for (const name of brought) {
        if (known.includes(name)) continue;
        const problem = configNameProblem(name, { project: true, taken: [...known, ...brought.filter(other => other !== name)] });
        if (problem) throw Error(`Profile name ${JSON.stringify(name)}: ${problem}`);
      }
      if (key.split(".").some(part => !part || unsafeKeys.includes(part))) throw Error("invalid project key");
      // The content rules judge only what this change brings; a value saved before them is reported in settings.
      const contentProblem = key.startsWith("burst.") ? burstValueProblem(key.split(".").slice(1), value) : null;
      if (contentProblem) throw Error(contentProblem);
      put(data, key, value);
      if (projectOwnedKey(key)) data.legacy_resolved = [...new Set([...(data.legacy_resolved ?? []), key])];
    }
    // legacy_resolved names the keys whose project choice, set or reset, has replaced the values member efforts still
    // hold from before profiles moved to the project: projectConfig no longer promotes those values, so a reset
    // returns to burst.json and the starter rather than bringing an effort's old value back. An entry earns its place
    // only while it retires such a value; one that retires nothing (a new profile, an effort that has since gone) is
    // dropped, so adding and resetting a profile leaves the file as it was (EFT-333).
    const legacy = memberProjectValues(cfg, current).map(entry => entry.key);
    const resolved = (data.legacy_resolved ?? []).filter((key: string) => legacy.some(member => retiredBy([key], member)));
    if (resolved.length) data.legacy_resolved = resolved;
    else delete data.legacy_resolved;
    data.name ??= current.root.split("/").at(-1) || current.root;
    data.folders ??= [{ path: current.root }];
    data.linear_projects ??= [];
    data.burst ??= {};
    if (setupKeys.some(key => Object.hasOwn(changes, key))) {
      const { value, problems } = projectSetup(data as Parameters<typeof projectSetup>[0]);
      if (hasProjectSetupProblems(problems)) throw Error(projectSetupProblemText(problems));
      if (Object.hasOwn(changes, "folders") && current.host === "local") {
        const before = new Set(current.folders.map(folder => folderPath(folder.path) ?? folder.path));
        value.folders.forEach((folder, i) => {
          if (before.has(folder.path)) return; // a saved folder that has since gone does not block other edits
          let isDirectory = false;
          try { isDirectory = statSync(folder.path).isDirectory(); } catch { /* missing or unreadable */ }
          if (!isDirectory) throw Error(`Context folder ${i + 1} path: No folder exists at ${folder.path}.`);
        });
      }
      Object.assign(data, value);
    }
    validate(data);
    for (const folder of data.folders) {
      const owner = projectIdentity({ project: { host: data.host, root: folder.path } });
      if (owner && owner.key !== data.key && stored().some(other => other.key === owner.key))
        throw Error("Folder already belongs to another project: " + folder.path);
    }
    writeJson(path, data);
    invalidateResolution();
    return projectConfig(cfg);
  });
}

/** The bootstrap a new checkout of this repository gets: its local project's saved `bootstrap`, if any. */
export function bootstrapSettings(checkout: string): Bootstrap | null {
  return withProjectResolution(() => {
    const owner = projectIdentity({ project: { host: "local", root: checkout } });
    if (!owner || !existsSync(pathOf(owner.key))) return null;
    const saved = readJson(pathOf(owner.key)).bootstrap;
    return object(saved) ? saved : null;
  });
}
