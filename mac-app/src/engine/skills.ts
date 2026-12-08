// Which skill a burst means, and whether the harness it runs on can use it.
//
// Candidate discovery (a bare name): the checkout's .agents/skills (the folder and each one above it, up to the git
// top), ~/.agents/skills, then rex-effort's own ~/.rex-effort/skills and burst.json skill_paths, then the native
// folders of the harness the burst runs. The first candidate is the skill: a different folder with the same name
// further down is reported (`others`), never swapped in because the harness happens to see it. Explicit paths (~/…, /…, ./…) are that folder. A skill's identity is its real path: two links to one
// folder are one skill, two folders with one name are two.
//
// Availability on the selected harness: a harness with a `skills` fragment (Claude's --plugin-dir) is handed the
// skill (delivery "plugin"). Any other harness must find that same folder itself, in its own discovery folders
// (delivery "native"). A path in the first message proves nothing, and rex-effort never links or copies a skill into
// a harness's folders: an unavailable skill is an error naming the skill, the harness and the choices.
import { readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { Bag } from "./core.ts";
import { topLevel } from "./gitinfo.ts";

export type Scope = "rex-effort" | "repo" | "user" | "config" | "path" | "system";
export interface Place {
  dir: string; // a folder of skill folders
  scope: Scope;
  legacy?: boolean; // still read, but deprecated by the harness
}
export interface Skill {
  name: string; // its folder's name, as the agent sees it
  spec: string; // as the profile or the run named it
  path: string; // real path of the folder: its identity
  source: string; // the folder of skills it was found in (the path's parent for an explicit path)
  scope: Scope;
  delivery: "plugin" | "native" | null; // null: the harness cannot use it
  seen: string | null; // native: where the harness finds it
  available: boolean;
  reason: string; // why not, with the choices; "" when available
  others: string[]; // other skills with this name that were not picked (real paths)
}

const file = (p: string) => statSync(p, { throwIfNoEntry: false })?.isFile();
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};
const expand = (p: string, home: string) => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p);
const tilde = (p: string, home: string) => (p === home ? "~" : p.startsWith(home + "/") ? "~" + p.slice(home.length) : p);

/** The folder and each one above it, up to `stop` (inclusive), or to / without one. */
function up(from: string, stop: string | null): string[] {
  const out: string[] = [];
  for (let d = resolve(from); ; d = dirname(d)) {
    out.push(d);
    if (d === stop || dirname(d) === d) return out;
  }
}
const gitTop = (checkout: string) => {
  try {
    return topLevel(checkout) || null;
  } catch {
    return null;
  }
};

/**
 * Where a harness kind finds skills by itself, highest precedence first.
 * Claude Code: .claude/skills in the folder and its parents, ~/.claude/skills (or $CLAUDE_CONFIG_DIR/skills).
 * Codex: .agents/skills (and the deprecated .codex/skills) from the folder up to the git top, ~/.agents/skills,
 *   $CODEX_HOME/skills (~/.codex/skills, deprecated), /etc/codex/skills. Same-named skills are all listed.
 * OpenCode: from the folder up to /, .opencode/skills (nearest wins), ~/.config/opencode/skills, then .agents/skills
 *   and .claude/skills (project, then global); the source registered last supplies a name, so the first place here
 *   that has the name is the one it loads. The singular skill/ folders it read before are kept.
 */
export function discovery(kind: string | null, checkout: string | null, env: Bag = process.env, home = homedir()): Place[] {
  // No checkout (an app-wide check, as settings make): only the user's and the system's folders.
  const top = checkout && (gitTop(checkout) || resolve(checkout));
  const repo = (sub: string[], stop: string | null, legacy = false) =>
    !checkout ? [] : up(checkout, stop).flatMap((d) => sub.map((s): Place => ({ dir: join(d, s), scope: "repo", legacy })));
  if (kind === "claude")
    return [...repo([".claude/skills"], top || null), { dir: join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "skills"), scope: "user" }];
  if (kind === "codex")
    return [
      ...repo([".agents/skills"], top || null),
      ...repo([".codex/skills"], top || null, true),
      { dir: join(home, ".agents/skills"), scope: "user" },
      { dir: join(env.CODEX_HOME || join(home, ".codex"), "skills"), scope: "user", legacy: true },
      { dir: "/etc/codex/skills", scope: "system" },
    ];
  if (kind === "opencode") {
    const config = join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode");
    const claude = !env.OPENCODE_DISABLE_CLAUDE_CODE && !env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS;
    return [
      ...repo([".opencode/skills", ".opencode/skill"], null),
      { dir: join(config, "skills"), scope: "user" },
      { dir: join(config, "skill"), scope: "user", legacy: true },
      ...repo([".agents/skills"], null),
      { dir: join(home, ".agents/skills"), scope: "user" },
      ...(claude ? [...repo([".claude/skills"], null), { dir: join(home, ".claude/skills"), scope: "user" as const }] : []),
    ];
  }
  return [];
}

/** Where a bare skill name is looked for, in order. */
export function candidatePlaces(conf: Bag, kind: string | null, checkout: string | null, env: Bag = process.env, home = homedir()): Place[] {
  const top = checkout && gitTop(checkout);
  return [
    ...(checkout ? up(checkout, top || resolve(checkout)) : []).map((d): Place => ({ dir: join(d, ".agents/skills"), scope: "repo" })),
    { dir: join(home, ".agents/skills"), scope: "user" },
    ...(conf._home ? [{ dir: join(conf._home, "skills"), scope: "rex-effort" as const }] : []),
    ...(conf.skill_paths || []).map((d: string): Place => ({ dir: expand(d, home), scope: "config" })),
    ...discovery(kind, checkout, env, home),
  ];
}

/** Every distinct skill a spec can mean, in candidate order, deduplicated by real path. */
function candidates(conf: Bag, spec: string, kind: string | null, checkout: string | null, env: Bag, home: string) {
  if (spec.startsWith(".") && !checkout) throw Error(`skill '${spec}': a path in the checkout, checked when a burst starts there`);
  const places: Place[] = spec.startsWith(".")
    ? [{ dir: dirname(resolve(checkout!, spec)), scope: "path" }]
    : /^[~/]/.test(spec)
      ? [{ dir: dirname(expand(spec, home)), scope: "path" }]
      : candidatePlaces(conf, kind, checkout, env, home);
  const leaf = spec.startsWith(".") ? basename(resolve(checkout!, spec)) : /^[~/]/.test(spec) ? basename(expand(spec, home)) : spec;
  const seen = new Map<string, { path: string; source: string; scope: Scope }>();
  for (const p of places) {
    const dir = join(p.dir, leaf),
      path = file(join(dir, "SKILL.md")) ? real(dir) : null;
    if (path && !seen.has(path)) seen.set(path, { path, source: p.dir, scope: p.scope });
  }
  return { tried: places.map((p) => join(p.dir, leaf)), found: [...seen.values()] };
}

/** Each skill folder in `places`, in order: its entry name, the folder and its real path. Links are followed. */
function entries(places: Place[]) {
  return places.flatMap((p) => {
    let names: string[];
    try {
      names = readdirSync(p.dir).filter((n) => !n.startsWith(".")).sort();
    } catch {
      return [];
    }
    return names.flatMap((n) => {
      const dir = join(p.dir, n),
        path = file(join(dir, "SKILL.md")) ? real(dir) : null;
      return path ? [{ name: n, dir, path, place: p }] : [];
    });
  });
}

/**
 * Where harness `kind` finds the skill at real path `path` by itself (`seen`, under whatever name it is linked as),
 * or the different skill it has under `name` instead (`other`).
 */
export function nativeHit(kind: string | null, name: string, path: string, checkout: string | null, env: Bag = process.env, home = homedir()) {
  const all = entries(discovery(kind, checkout, env, home));
  // OpenCode keeps one skill per name, the first place's: a link wins only where its name is not taken before it.
  const live = kind === "opencode" ? all.filter((e, i) => all.findIndex((f) => f.name === e.name) === i) : all;
  const hit = live.find((e) => e.path === path);
  if (hit) return { seen: hit.dir, other: null };
  return { seen: null, other: all.find((e) => e.name === name)?.dir ?? null };
}

function judge(s: Omit<Skill, "delivery" | "seen" | "available" | "reason">, agent: string, h: Bag, kind: string | null, checkout: string | null, env: Bag, home: string): Skill {
  if (h.skills) return { ...s, delivery: "plugin", seen: null, available: true, reason: "" };
  if (!kind)
    return {
      ...s,
      delivery: null,
      seen: null,
      available: false,
      reason: `harness ${agent} has no kind, so rex-effort cannot tell where it reads skills: set agents.${agent}.kind, or omit the skill for this run (--without-skill ${s.name})`,
    };
  const hit = nativeHit(kind, s.name, s.path, checkout, env, home);
  if (hit.seen) return { ...s, delivery: "native", seen: hit.seen, available: true, reason: "" };
  const places = discovery(kind, checkout, env, home).filter((p) => p.scope !== "repo");
  const shared = join(home, ".agents/skills"),
    link = join(shared, s.name);
  const fix = hit.other
    ? `${kind} loads a different '${s.name}' (${tilde(hit.other, home)}): rename one of them, or`
    : file(join(link, "SKILL.md"))
      ? `${tilde(link, home)} is a different skill with this name: rename one of them, or`
      : `Make this same folder available to every harness that reads ~/.agents/skills: ln -s ${tilde(s.path, home)} ${tilde(link, home)} (or commit it to the repo's .agents/skills), or`;
  return {
    ...s,
    delivery: null,
    seen: null,
    available: false,
    reason:
      `skill '${s.name}' (${tilde(s.path, home)}, found in ${tilde(s.source, home)}) is not available to ${kind} (harness ${agent}): ` +
      `${kind} reads skills from the checkout's own folders and ${places.map((p) => tilde(p.dir, home)).join(", ")}. ` +
      `${fix} omit it for this run (--without-skill ${s.name}), or use a harness that loads it (one with a skills option, as claude).`,
  };
}

/**
 * The skills `p` runs with on harness `agent`, judged for it. A bare name is its first candidate. Throws when a spec matches nothing or two different skills would share a name.
 */
export function selectSkills(conf: Bag, p: Bag, checkout: string | null, fallback = "claude", env: Bag = process.env, home = homedir()): Skill[] {
  const agent = p.agent || fallback,
    h: Bag = Object.hasOwn(conf.agents || {}, agent) ? conf.agents[agent] : { cmd: agent },
    kind = ["claude", "codex", "opencode"].includes(h.kind) ? h.kind : null;
  const out: Skill[] = [];
  for (const spec of p.skills || []) {
    const { tried, found } = candidates(conf, spec, kind, checkout, env, home);
    if (!found.length)
      throw Error(
        `skill '${spec}': no SKILL.md in ${tried.join(", ")}` +
          (checkout || /^[~/.]/.test(spec) ? "" : " (a burst also looks in its checkout's .agents/skills)"),
      );
    const [first, ...rest] = found;
    const pick = judge({ name: basename(first!.path), spec, ...first!, others: rest.map((f) => f.path) }, agent, h, kind, checkout, env, home);
    if (out.some((o) => o.path === pick.path)) continue;
    const clash = out.find((o) => o.name === pick.name);
    if (clash) throw Error(`two different skills are named '${pick.name}': ${clash.path} and ${pick.path}; keep one`);
    out.push(pick);
  }
  return out;
}

/** The launched skills again (a switch keeps them), judged for the new harness. */
export function relaunchSkills(conf: Bag, recorded: Bag[], p: Bag, checkout: string | null, fallback = "claude", env: Bag = process.env, home = homedir()): Skill[] {
  const agent = p.agent || fallback,
    h: Bag = Object.hasOwn(conf.agents || {}, agent) ? conf.agents[agent] : { cmd: agent },
    kind = ["claude", "codex", "opencode"].includes(h.kind) ? h.kind : null;
  return recorded.map((r) => {
    const path = real(r.path);
    if (!path || !file(join(path, "SKILL.md")))
      throw Error(`skill '${r.name}' this block was launched with is gone from ${r.path}; omit it (--without-skill ${r.name})`);
    return judge({ name: r.name, spec: r.spec ?? r.name, path, source: r.source ?? dirname(r.path), scope: r.scope ?? "path", others: [] }, agent, h, kind, checkout, env, home);
  });
}

/** Drop run-only omissions (by name or spec); each must match a selected skill. */
export function omit<T extends { name: string; spec: string }>(list: T[], without: string[] = []): T[] {
  for (const w of without)
    if (!list.some((s) => s.name === w || s.spec === w)) throw Error(`--without-skill ${w}: no skill named ${w} in this run (${list.map((s) => s.name).join(", ") || "none"})`);
  return list.filter((s) => !without.some((w) => s.name === w || s.spec === w));
}

export class SkillsUnavailable extends Error {
  skills: Skill[];
  constructor(skills: Skill[]) {
    super(skills.filter((s) => !s.available).map((s) => s.reason).join("\n"));
    this.skills = skills;
  }
}
export function requireAvailable(list: Skill[]): Skill[] {
  if (list.some((s) => !s.available)) throw new SkillsUnavailable(list);
  return list;
}

/** What a block records about its skills. */
export const recorded = (list: Skill[]) =>
  list.map(({ name, spec, path, source, scope, delivery, seen }) => ({ name, spec, path, source, scope, delivery, seen }));

/**
 * The skills a run could add, for a picker: each one harness `agent` can use from `checkout` (its native folders,
 * plus what rex-effort can hand a harness that takes skills), with where it came from. `selected` are left out.
 */
export function discoverable(conf: Bag, agent: string, checkout: string | null, selected: Skill[] = [], env: Bag = process.env, home = homedir()) {
  const h: Bag = Object.hasOwn(conf.agents || {}, agent) ? conf.agents[agent] : { cmd: agent },
    kind = ["claude", "codex", "opencode"].includes(h.kind) ? h.kind : null,
    taken = new Set(selected.map((s) => s.path));
  const places = h.skills ? candidatePlaces(conf, kind, checkout, env, home) : discovery(kind, checkout, env, home);
  const out: { name: string; path: string; source: string; scope: Scope; delivery: "plugin" | "native" }[] = [];
  for (const e of entries(places)) {
    if (taken.has(e.path)) continue;
    taken.add(e.path);
    if (!h.skills && !nativeHit(kind, e.name, e.path, checkout, env, home).seen) continue; // shadowed by name
    out.push({ name: e.name, path: e.path, source: e.place.dir, scope: e.place.scope, delivery: h.skills ? "plugin" : "native" });
  }
  return out;
}
