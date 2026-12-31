import { connectionStoreFile } from "../shared/connectionProtocol.ts";
import type { SkillCheck } from "../shared/effort.ts";
import { projectConfig, projectIdentity } from "./projectConfig.ts";
import { HARNESS_KINDS, storedProblems } from "../shared/settingsSchema.ts";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { defaults, effortHome, engineExecutable, engineResources, root, type Bag } from "./core.ts";
import { selectSkills, type Skill } from "./skills.ts";
import { nodePath } from "./ownership.ts";
import type { Profile, SettingRow } from "../shared/effort.ts";
import { checkoutPolicyFieldProblem, profileFieldProblem } from "../shared/configRules.ts";

const starterDir = join(engineResources, "starter");
export const starter: Bag = JSON.parse(readFileSync(join(starterDir, "burst.json"), "utf8"));
export const kinds: readonly string[] = HARNESS_KINDS;
const options = ["model", "effort", "plugin", "skills", "tools"];
const notFlags = ["cmd", "prompt", "dialogs", "kind", "models", "default_model", "thread", "resume", "continue", "hooks"];
export const expand = (p: string) => (p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);
const file = (p: string) => statSync(p, { throwIfNoEntry: false })?.isFile();
const directory = (p: string) => statSync(p, { throwIfNoEntry: false })?.isDirectory();
const object = (v: unknown): v is Bag => !!v && typeof v === "object" && !Array.isArray(v);
const read = (p: string): Bag => JSON.parse(readFileSync(p, "utf8"));
const own = (o: Bag, k: string) => Object.hasOwn(o, k);
export const fill = (text: string, values: Bag) =>
  Object.entries(values).reduce((s, [k, v]) => s.replaceAll("{" + k + "}", () => String(v)), text);

export function merge(a: Bag, b: Bag): Bag {
  const out = structuredClone(a);
  for (const [k, v] of Object.entries(b)) {
    const value = object(v) && own(out, k) && object(out[k]) ? merge(out[k], v) : structuredClone(v);
    Object.defineProperty(out, k, { value, writable: true, configurable: true, enumerable: true });
  }
  return out;
}

export function loadBurst(
  cfg: Bag, path = join(effortHome, "burst.json"),
  { initialize = true, readProjectBlocks }: { initialize?: boolean; readProjectBlocks?: () => Bag[] } = {},
): Bag {
  const home = dirname(path);
  if (initialize && !existsSync(path)) {
    mkdirSync(home, { recursive: true });
    const temp = mkdtempSync(join(home, ".burst-")),
      fresh = join(temp, "burst.json");
    try {
      writeFileSync(fresh, "{}\n", { mode: 0o600 });
      try {
        linkSync(fresh, path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  const identity = projectIdentity(cfg, undefined, readProjectBlocks), project = identity ? projectConfig(cfg, identity, true) : null;
  if (project?.conflicts.length) throw Error("Project configuration conflict: " + project.conflicts.map(c => c.key + " (" + c.efforts.join(", ") + ")").join("; ") + ". Set an explicit project override with project-config --update.");
  let global: Bag;
  try {
    global = read(path);
  } catch (error) {
    if (initialize || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    global = {};
  }
  if (lstatSync(join(home, connectionStoreFile), { throwIfNoEntry: false })) delete global.hosts;
  return { ...resolveBurst(cfg.burst, global, project?.burst), _home: home, _global: global, _project: project?.burst ?? {}, _projectKey: project?.key };
}

/** The settings in effect for one effort, from what it, burst.json and its project (if any) each set. */
export function resolveBurst(own: Bag | undefined, global: Bag, project?: Bag): Bag {
  const mine = structuredClone(own || {});
  if (project) { delete mine.profiles; delete mine.default; }
  const conf = merge(merge(merge(starter, global), mine), project ?? {});
  // The Checkout policy is per project and per effort: an effort's own setting is the more specific one.
  if (mine.checkout_policy) conf.checkout_policy = merge(conf.checkout_policy || {}, mine.checkout_policy);
  // Project profiles cannot inherit a different orchestrator harness from each member effort.
  if (project) for (const profile of Object.values<Bag>(conf.profiles)) profile.agent ??= "claude";
  return conf;
}

export function resolveProfile(
  conf: Bag,
  profile?: string,
  skills: string[] = [],
  flags: Bag = {},
  without: string[] = [],
): Bag {
  const name = profile || conf.default;
  if (name && !own(conf.profiles, name))
    throw Error(`no profile '${name}'; profiles: ${Object.keys(conf.profiles).join(", ")}`);
  const p: Bag = { until: "report", place: "worktree", ...conf.profiles[name], profile: name || "" };
  for (const [k, v] of Object.entries(flags)) if (v != null && v !== false) p[k] = v;
  p.skills = [...(p.skills || []), ...skills];
  // A run-only omission: this run's copy of the profile, never the saved one.
  for (const w of without)
    if (!p.skills.some((s: string) => s === w || basename(s) === w))
      throw Error(`--without-skill ${w}: no skill named ${w} in this run (${p.skills.join(", ") || "none"})`);
  p.skills = p.skills.filter((s: string) => !without.some((w) => s === w || basename(s) === w));
  if (!own(conf.finish, p.until))
    throw Error(`no finish mode '${p.until}'; finish modes: ${Object.keys(conf.finish).join(", ")}`);
  return p;
}

/** POSIX shlex.split: parse quoting, without expansion or a shell. */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  let word = "",
    quote = "",
    begun = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if ((!quote || quote === '"') && c === "\\") {
      if (++i >= s.length) throw Error("No escaped character");
      if (quote && !['"', "\\"].includes(s[i]!)) word += "\\";
      word += s[i];
      begun = true;
    } else if (quote) {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      begun = true;
    } else if (/^[ \t\r\n]$/.test(c)) {
      if (begun) out.push(word);
      begun = false;
      word = "";
    } else {
      word += c;
      begun = true;
    }
  }
  if (quote) throw Error("No closing quotation");
  if (begun) out.push(word);
  return out;
}
export const shellJoin = (args: string[]) =>
  args.map((s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : "'" + s.replaceAll("'", "'\"'\"'") + "'")).join(" ");

export function harness(conf: Bag, p: Bag, fallback = "claude"): Bag {
  const name = p.agent || fallback;
  return own(conf.agents, name) ? conf.agents[name] : { cmd: name };
}
export const kind = (c: Bag, p: Bag, f = "claude"): string | null => {
  const k = harness(c, p, f).kind;
  return kinds.includes(k) ? k : null;
};
const starts = (pattern: string, value: string) => new RegExp("^(?:" + pattern + ")").test(value);
export function modelOf(conf: Bag, p: Bag, fallback = "claude"): [string | null, string] {
  const h = harness(conf, p, fallback),
    m = p.model;
  if (
    !m ||
    (h.models && starts(h.models, m)) ||
    !Object.values<Bag>(conf.agents).some((o) => o.kind !== h.kind && o.models && starts(o.models, m))
  )
    return [m || null, ""];
  return [
    h.default_model || null,
    `model ${m} is not one harness ${p.agent || fallback} runs: it runs ${h.default_model || "its own default model"}`,
  ];
}
/** The model a block runs and where it came from: a run's --model, the profile's, or the harness's own default. */
export function modelChoice(conf: Bag, p: Bag, override: string | undefined, fallback = "claude"): Pick<SkillCheck, "model" | "model_source"> {
  const model = modelOf(conf, p, fallback)[0];
  return { model, model_source: !model ? "default" : override && model === override ? "override" : model === p.model ? "profile" : "default" };
}
export function ignored(conf: Bag, p: Bag, fallback = "claude") {
  const h = harness(conf, p, fallback);
  return ["model", "effort", "tools"].filter((k) => p[k] && !h[k]);
}

export function pluginDir(conf: Bag, p: Bag) {
  if (!p.plugin) return null;
  let path = expand(p.plugin);
  if (!directory(path)) path = resolve(conf._home, "plugins", p.plugin);
  if (!directory(path)) throw Error(`plugin '${p.plugin}': no folder ${path}`);
  return realpathSync(path);
}
export function bundle(found: readonly (readonly [string, string])[], dest: string) {
  // A new bundle keeps files used by a concurrently starting harness intact.
  mkdirSync(dirname(dest), { recursive: true });
  const dir = mkdtempSync(dest + "-");
  mkdirSync(join(dir, ".claude-plugin"));
  mkdirSync(join(dir, "skills"));
  writeFileSync(
    join(dir, ".claude-plugin/plugin.json"),
    JSON.stringify({ name: "burst", description: "skills for one rex-effort burst", version: "0.1.0" }),
  );
  for (const [name, path] of found) symlinkSync(path, join(dir, "skills", name));
  return dir;
}
export function command(conf: Bag, p: Bag, first?: string, fallback = "claude", skillsDir?: string): string[] {
  const h = harness(conf, p, fallback);
  const values: Bag = { ...p, plugin: pluginDir(conf, p), skills: skillsDir, model: modelOf(conf, p, fallback)[0] };
  const argv = splitArgs(h.cmd);
  for (const k of [...options, ...Object.keys(h).filter((k) => !options.includes(k) && !notFlags.includes(k))])
    if (values[k] && h[k]) argv.push(...splitArgs(h[k]).map((t) => fill(t, { [k]: values[k] })));
  argv.push(...hookArgs(h));
  if (first !== undefined) argv.push(...splitArgs(h.prompt ?? "{prompt}").map((t) => (t === "{prompt}" ? first : t)));
  if (!argv[0]) throw Error("empty harness command");
  return argv;
}
/** A value as TOML inline syntax, for a harness's `-c key=value` override. */
export function inlineToml(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(inlineToml).join(", ") + "]";
  if (object(v))
    return "{ " + Object.entries(v).map(([k, x]) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k)) + " = " + inlineToml(x)).join(", ") + " }";
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  throw Error("no TOML for " + JSON.stringify(v));
}
const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : object(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
/**
 * Codex's `hooks.state` entries that mark exactly these `-c hooks=` (or thread config) hooks trusted, as Codex records
 * a hook a person reviewed: so Codex runs them with no "Hooks need review" prompt and trusts no other hook.
 * shortcut: Codex's hook key and hash (codex-rs hooks discovery, checked against `hooks/list` of Codex 0.175); if
 * Codex changes them, these hooks show in its review prompt again instead of running unreviewed.
 */
export function hookTrust(hooks: Bag): Bag {
  const state: Bag = {};
  for (const [event, groups] of Object.entries<Bag[]>(hooks)) {
    const label = event.replace(/(?<=.)[A-Z]/g, (c) => "_" + c).toLowerCase();
    groups.forEach((g, gi) =>
      g.hooks.forEach((x: Bag, hi: number) => {
        const identity = JSON.stringify(sortKeys({ event_name: label, matcher: g.matcher, hooks: [{ async: false, ...x }] }));
        state[`/<session-flags>/config.toml:${label}:${gi}:${hi}`] = { trusted_hash: "sha256:" + createHash("sha256").update(identity).digest("hex") };
      }),
    );
  }
  return state;
}
/**
 * The edit hooks rex-effort gives a harness that has no plugin to carry them: `hooks/<kind>.json` (Codex's
 * PreToolUse and PostToolUse on apply_patch), with `{cli}` naming this rex-effort, and `state` trusting them
 * (`hookTrust`). Null when the harness has no `hooks` setting or its kind no hooks file.
 */
export function editHooks(h: Bag): Bag | null {
  const path = join(root, "hooks", String(h.kind) + ".json");
  if (!h.hooks || !h.kind || h.kind === "claude" || !file(path)) return null;
  const cli = "ELECTRON_RUN_AS_NODE=1 " + shellJoin([nodePath(), engineExecutable]);
  const hooks: Bag = JSON.parse(readFileSync(path, "utf8"), (_k, v) => (typeof v === "string" ? v.replaceAll("{cli}", () => cli) : v));
  return { ...hooks, state: hookTrust(hooks) };
}
/** The harness's `hooks` flags with `{hooks}` filled, for a launch on `cmd`. */
export function hookArgs(h: Bag): string[] {
  const hooks = editHooks(h);
  return hooks ? splitArgs(h.hooks).map((t) => fill(t, { hooks: inlineToml(hooks) })) : [];
}
/**
 * The harness command that carries on a recorded conversation instead of starting one: the launch command with the
 * harness's `continue` flags (Claude: `--resume {conversation}`), or its own `resume` command (Codex: a thread).
 */
export function resumeCommand(conf: Bag, p: Bag, conversation: string, fallback = "claude", skillsDir?: string): string[] {
  const h = harness(conf, p, fallback);
  if (h.continue) return [...command(conf, p, undefined, fallback, skillsDir), ...splitArgs(h.continue).map((t) => fill(t, { conversation }))];
  // No hook flags here: any `-c` would take a resumed Codex TUI out of its daemon, which holds the thread's hooks.
  if (h.resume) return splitArgs(h.resume).map((t) => t.replaceAll("{thread}", () => conversation));
  throw Error(`harness '${p.agent || fallback}' cannot resume a conversation: give it a continue or resume setting`);
}
function promptPaths(conf: Bag, name: string) {
  const path = expand(name);
  return isAbsolute(path) ? [path] : [join(conf._home, "prompts", name), join(starterDir, "prompts", name)];
}
export function promptFile(conf: Bag, name: string) {
  const tried = promptPaths(conf, name),
    path = tried.find(file);
  if (!path) throw Error(`prompt '${name}': no file at ${tried.join(" or ")}`);
  return readFileSync(path, "utf8").trim();
}
export function promptInfo(conf: Bag, name: string) {
  if (
    (!name || name.includes("/") || /^[.~-]/.test(name)) &&
    !Object.values<Bag>(conf.profiles).some((p) => p.prompt === name)
  )
    throw Error(`prompt '${name}': not a file name (ui.md) or the prompt of a profile; refused`);
  const paths = promptPaths(conf, name),
    selected = paths.find(file),
    builtin = paths.length === 2 && file(paths[1]!);
  return {
    name,
    path: selected || paths[0]!,
    text: selected ? promptFile(conf, name) : "",
    source: selected === paths[1] && builtin ? "built-in" : "global",
    builtin: !!builtin,
  };
}
export function writePrompt(conf: Bag, name: string, text: string | null) {
  const info = promptInfo(conf, name),
    path = promptPaths(conf, name)[0]!;
  if (text === null) {
    if (!info.builtin) throw Error(`prompt '${name}': no built-in to go back to; edit it instead`);
    if (file(path)) unlinkSync(path);
    return `${path}: removed, the built-in ${name} is read again`;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text.replace(/\n+$/, "") + "\n");
  return `${path}: written`;
}
export function firstMessage(
  c: Bag,
  p: Bag,
  name: string,
  session: string,
  checkout: string,
  brief: string,
  report: string,
  fallback = "claude",
  marks: Bag = {},
  selected?: Skill[],
) {
  const parts: string[] = [];
  if (p.prompt) parts.push(fill(promptFile(c, p.prompt), marks));
  const found = (selected ?? selectSkills(c, p, checkout, fallback)).map((s) => [s.name, s.path] as const),
    texts = c.texts;
  if (found.length) {
    if (harness(c, p, fallback).skills)
      parts.push(fill(texts.skills_loaded, { skills: found.map(([n]) => n).join(", ") }));
    else
      parts.push(
        fill(texts.skills_listed, {
          skills: found
            .map(([n, d]) => {
              const path = join(d, "SKILL.md"),
                desc =
                  readFileSync(path, "utf8")
                    .match(/^description:\s*(.+)$/m)?.[1]
                    ?.trim()
                    .slice(0, 200) || "no description";
              return `- ${n}: ${desc} (${path})`;
            })
            .join("\n"),
        }),
      );
  }
  if (parts.length) parts.push(fill(texts.where, { name, session, checkout, report }));
  return [...parts, fill(texts.read, { brief })].join("\n\n");
}
export function burstChecks(c: Bag, p: Bag): string[] {
  const checks: string[] = [...(c.checks?.[p.until] || [])];
  if (p.proof && !checks.includes("proof")) checks.push("proof");
  return checks;
}
export function nextName(st: Bag, taken: Iterable<string> = []) {
  const used = new Set(taken);
  let n = Number(st.burst_n || 0) + 1;
  while (used.has("BURST-" + n)) n++;
  st.burst_n = n;
  return "BURST-" + n;
}
function flat(d: Bag, pre = "", out: Bag = Object.create(null)): Bag {
  for (const [k, v] of Object.entries(d)) {
    if (k.startsWith("_")) continue;
    if (object(v) && Object.keys(v).length) flat(v, pre + k + ".", out);
    else out[pre + k] = v;
  }
  return out;
}
export function problems(c: Bag): Bag {
  // Types and ranges first, from the settings schema, over the merged settings (global-only keys included).
  const out: Bag = Object.assign(Object.create(null), storedProblems("global",
    Object.fromEntries(Object.entries(c).filter(([k]) => !k.startsWith("_")))));
  if (c.default && !own(c.profiles, c.default)) out.default ??= "no such profile";
  for (const n of Object.keys(c.profiles)) {
    const key = "profiles." + n + ".";
    // A profile with a value of the wrong type is reported as that; what it would run is judged once it is fixed.
    if (Object.keys(out).some(k => k === key.slice(0, -1) || k.startsWith(key))) continue;
    let p: Bag;
    try {
      p = resolveProfile(c, n);
    } catch (e) {
      out[key + "until"] = (e as Error).message;
      continue;
    }
    for (const [k, fn] of Object.entries({
      // A value saved before the content rules (shared/configRules.ts) still loads; its row says what to change.
      dir: () => { const problem = profileFieldProblem("dir", p.dir); if (problem) throw Error(problem); },
      prompt: () => {
        const problem = profileFieldProblem("prompt", p.prompt);
        if (problem) throw Error(problem);
        return p.prompt && promptFile(c, p.prompt);
      },
      plugin: () => pluginDir(c, p),
      skills: () => {
        const repeated = profileFieldProblem("skills", c.profiles[n]?.skills);
        if (repeated) throw Error(repeated);
        // Profiles are app-wide: judged with no checkout, so only user and global folders count here; a checkout's
        // own .agents/skills is looked at when a burst starts in it.
        const bad = selectSkills(c, { ...p, skills: p.skills.filter((s: string) => !s.startsWith(".")) }, null)
          .filter((s) => !s.available)
          .map((s) => s.reason);
        if (bad.length) throw Error(bad.join("\n"));
      },
    }))
      try {
        fn();
      } catch (e) {
        out[key + k] = (e as Error).message;
      }
    const warning = modelOf(c, p)[1];
    if (warning) out[key + "model"] = warning;
    for (const k of ignored(c, p))
      out[key + k] = `ignored: harness ${p.agent || "claude"} has no ${k} flag, so it runs on its own ${k}`;
    if (p.proof && !p.skills.length && !p.plugin)
      out[key + "proof"] = "proof is required but no skill says how: add your proof skill to skills";
  }
  for (const [n, list] of Object.entries<string[]>(c.checks || {})) {
    if (!Array.isArray(list)) continue;
    const bad = list.filter((s) => !["pr", "proof", "green", "report"].includes(s) && !own(c.check_commands || {}, s));
    if (bad.length) out["checks." + n] = "no check named " + bad.join(", ") + ": it never passes";
  }
  // Content the types allow but that can't work (an empty or repeated checkout), from shared/configRules.ts.
  for (const k of ["protected", "pinned"]) {
    const v = c.checkout_policy?.[k], problem = Array.isArray(v) ? checkoutPolicyFieldProblem(k, v) : null;
    if (problem) out["checkout_policy." + k] ??= problem;
  }
  try {
    promptFile(c, c.conventions);
  } catch (e) {
    out.conventions = (e as Error).message;
  }
  return out;
}
export function settings(cfg: Bag, options?: { initialize?: boolean }): SettingRow[] {
  const c = loadBurst(cfg, undefined, options),
    raw = cfg._path ? read(cfg._path) : {},
    glob = flat(c._global),
    mine = flat(cfg.burst || {}),
    bad = problems(c),
    project = flat(c._project),
    // What the effort's own file holds that the settings schema refuses (an unknown key, a wrong type or range).
    stored = storedProblems("effort", raw);
  for (const [k, v] of Object.entries(stored)) if (k.startsWith("burst.")) bad[k.slice("burst.".length)] ??= v;
  const rows = Object.keys(defaults)
    .filter((k) => k !== "burst")
    .map((k): SettingRow => {
      const invalid =
        k === "merge_ready" && Array.isArray(cfg[k])
          ? cfg[k].filter(
              (s: unknown) => !["ready", "green", "approved", "proof"].includes(s as string) && !own(c.check_commands || {}, s as string),
            )
          : [];
      const problem = Object.entries(stored).find(([key]) => key === k || key.startsWith(k + "."));
      return {
        area: "Effort",
        key: k,
        value: cfg[k],
        source: own(raw, k) ? "effort" : "built-in",
        problem: problem ? (problem[0] === k ? "" : problem[0] + ": ") + problem[1]
          : invalid.length ? `no check named ${invalid.join(", ")}: never merge-ready` : "",
      };
    });
  // A key in the effort's file that is no setting at all: listed so it can be seen and removed.
  for (const [k, v] of Object.entries(stored))
    if (!k.startsWith("burst.") && !own(defaults, k.split(".")[0]!))
      rows.push({ area: "Effort", key: k, value: raw[k], source: "effort", problem: v });
  function area(k: string) {
    const [top, sub] = k.split(".");
    if (sub && ["profiles", "agents"].includes(top!)) return (top === "profiles" ? "Profile " : "Harness ") + sub;
    return ["finish", "checks", "check_commands", "nudges"].includes(top!)
      ? "Finishing"
      : top === "texts"
        ? "Wording"
        : top === "checkout_policy"
          ? "Checkout policy"
          : "Burst";
  }
  const burstRows = Object.entries(flat(c)).map(([k, v]): SettingRow => {
    const problem = bad[k] || "";
    delete bad[k];
    return {
      key: "burst." + k,
      value: v,
      source: own(project, k) && !(k.startsWith("checkout_policy.") && own(mine, k)) ? "project" : own(mine, k) && !(c._projectKey && (k === "default" || k.startsWith("profiles."))) ? "effort" : own(glob, k) ? "global" : "built-in",
      problem,
      area: area(k),
    };
  });
  for (const [k, v] of Object.entries(bad))
    burstRows.push({ key: "burst." + k, value: "", source: "", problem: v, area: area(k) });
  const order = [...new Set(burstRows.map((r) => r.area).filter((s) => s.startsWith("Profile")))];
  burstRows.sort((a, b) => {
    const i = order.indexOf(a.area),
      j = order.indexOf(b.area);
    return i >= 0 && j >= 0 ? i - j : i >= 0 ? -1 : j >= 0 ? 1 : a.area < b.area ? -1 : a.area > b.area ? 1 : 0;
  });
  return [...rows, ...burstRows];
}
export function profiles(cfg: Bag, options?: { initialize?: boolean }): Profile[] {
  const c = loadBurst(cfg, undefined, options),
    glob = c._global,
    mine = cfg.burst || {},
    fallback = cfg.agent_cmd || "claude";
  return Object.entries<Bag>(c.profiles).map(([n, raw]) => {
    const p: Bag = { until: "report", place: "worktree", ...raw, skills: raw.skills || [] };
    const source: Profile["source"] = {};
    for (const k of Object.keys({ ...glob.profiles?.[n], ...mine.profiles?.[n], ...c._project.profiles?.[n] }))
      source[k] = own(c._project.profiles?.[n] || {}, k) ? "project" : !c._projectKey && own(mine.profiles?.[n] || {}, k) ? "effort" : "global";
    if (own(c._project, "default")) source.default = "project";
    else if (own(mine, "default") || own(glob, "default")) source.default = !c._projectKey && own(mine, "default") ? "effort" : "global";
    let cmd: string;
    try {
      cmd = shellJoin(command(c, p, undefined, fallback));
    } catch (e) {
      cmd = (e as Error).message;
    }
    const h = harness(c, p, fallback);
    const warning =
      p.model && !(h.model || "").includes("{model}") && !(h.resume && h.thread)
        ? `${p.agent || fallback} ignores ${p.model} because it does not take a profile model`
        : modelOf(c, p, fallback)[1];
    return {
      model_warning: warning,
      name: n,
      default: n === c.default,
      agent: p.agent || fallback,
      kind: kind(c, p, fallback),
      command: cmd,
      model: p.model || null,
      effort: p.effort || null,
      until: p.until,
      place: p.place,
      dir: p.dir || null,
      shared: !!p.shared,
      readonly: !!p.readonly,
      skills: p.skills,
      prompt: p.prompt || null,
      source,
    };
  });
}
