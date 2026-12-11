import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SlashCommand } from "../shared/effort.ts";
import { CLAUDE_BUILTINS, CODEX_BUILTINS } from "./harnessCommands.ts";

// The slash commands a block's harness takes: its built-ins, then the skills and commands it loads from disk.
// Claude Code: ~/.claude/{skills,commands}, .claude/{skills,commands} in the block's folder and its parents, and the
// enabled plugins (installed_plugins.json + enabledPlugins, and any --plugin-dir on its command line) as plugin:name.
// Codex: its built-ins and ~/.codex/prompts as prompts:name.

/** The YAML frontmatter's top-level scalars (`key: value`, quoted, folded `>`/`|` or wrapped); {} without one. */
export function frontmatter(md: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  if (!m) return {};
  const out: Record<string, string> = {};
  const lines = m[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(lines[i]!);
    if (!kv) continue;
    let v = kv[2]!.trim();
    const block = /^[>|][-+]?$/.test(v);
    const more: string[] = [];
    while (i + 1 < lines.length && /^(\s+\S|\s*$)/.test(lines[i + 1]!)) more.push(lines[++i]!.trim());
    if (block) v = more.join(v[0] === "|" ? "\n" : " ").trim();
    else if (more.length) v = [v, ...more].join(" ").trim();
    if (/^(".*"|'.*')$/s.test(v)) v = v.slice(1, -1);
    out[kv[1]!] = v;
  }
  return out;
}

const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, "utf8").catch(() => "null"));

/** <dir>/<name>/SKILL.md each, named by its frontmatter (else the folder); user-invocable: false is left out. */
async function skillsIn(dir: string, prefix: string, source: SlashCommand["source"]): Promise<SlashCommand[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const found = await Promise.all(
    names.sort().map(async (n) => {
      const md = await readFile(join(dir, n, "SKILL.md"), "utf8").catch(() => null);
      if (md === null) return null;
      const f = frontmatter(md);
      if (f["user-invocable"] === "false") return null;
      return { name: prefix + (f.name || n), description: f.description ?? "", source };
    }),
  );
  return found.filter((c) => c !== null);
}

/** <dir>/*.md each: a command named by its file. Implementation note: top level only; subfolders when someone uses them. */
async function commandsIn(dir: string, prefix: string, source: SlashCommand["source"]): Promise<SlashCommand[]> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".md")).sort();
  return Promise.all(
    names.map(async (n) => {
      const md = await readFile(join(dir, n), "utf8").catch(() => "");
      const description = frontmatter(md).description ?? md.replace(/^---[\s\S]*?---/, "").trim().split("\n")[0] ?? "";
      return { name: prefix + n.slice(0, -3), description, source };
    }),
  );
}

/** The harness a block runs: the board's (its burst's kind, or Rex's status) when it has one, else the guess from its process. */
export function blockHarness(board: unknown, proc: Parameters<typeof harnessOf>[0]): string | null {
  return typeof board === "string" && /^[\w-]{1,40}$/.test(board) ? board : harnessOf(proc);
}

/** The harness executable in the foreground process reported by Rex. */
export function harnessOf(proc: { argv0?: string; invoked_path?: string; path?: string }): "claude" | "codex" | "opencode" | null {
  const names = [proc.argv0, proc.invoked_path, proc.path].filter(Boolean).map((p) => basename(p!));
  if (names.some((n) => n.startsWith("claude"))) return "claude";
  if (names.some((n) => n.startsWith("codex"))) return "codex";
  if (names.includes("opencode")) return "opencode";
  return null;
}

/** The --plugin-dir folders on a command line (`ps -o args=`), before its `--` (the prompt). Implementation note: no spaces in paths. */
export function pluginDirs(args: string): string[] {
  const head = args.split(" -- ")[0]!;
  return [...head.matchAll(/--plugin-dir[= ](\S+)/g)].map((m) => m[1]!);
}

/** The folder and its parents, up to (not including) home or the root. */
function ancestors(dir: string, home: string): string[] {
  const out: string[] = [];
  for (let d = dir; d !== home && dirname(d) !== d; d = dirname(d)) out.push(d);
  return out;
}

/** The plugins Claude Code loads in cwd: installed for the user or for a project cwd is in, and enabled. */
async function plugins(home: string, cwd: string, dirs: string[]): Promise<{ name: string; path: string }[]> {
  const installed = (await readJson(join(home, ".claude/plugins/installed_plugins.json")))?.plugins ?? {};
  const enabled: Record<string, boolean> = {};
  for (const f of [join(home, ".claude/settings.json"), join(cwd, ".claude/settings.json"), join(cwd, ".claude/settings.local.json")])
    Object.assign(enabled, (await readJson(f))?.enabledPlugins);
  const out: { name: string; path: string }[] = [];
  for (const [key, entries] of Object.entries<any[]>(installed)) {
    if (enabled[key] !== true || !Array.isArray(entries)) continue;
    const e = entries.find(
      (x) => x?.scope === "user" || (x?.projectPath && (cwd === x.projectPath || cwd.startsWith(`${x.projectPath}/`))),
    );
    if (e?.installPath) out.push({ name: key.split("@")[0]!, path: e.installPath });
  }
  // Plugins synced from claude.ai: synced/<account>/<name>, enabled as name@synced.
  const synced = join(home, ".claude/plugins/synced");
  for (const account of await readdir(synced).catch(() => [] as string[]))
    for (const n of await readdir(join(synced, account)).catch(() => [] as string[]))
      if (enabled[`${n}@synced`] === true) out.push({ name: n, path: join(synced, account, n) });
  for (const d of dirs) out.push({ name: (await readJson(join(d, ".claude-plugin/plugin.json")))?.name ?? basename(d), path: d });
  return out;
}

/** First of each name wins: built-ins, then personal, project and plugin entries. */
function unique(lists: SlashCommand[][]): SlashCommand[] {
  const seen = new Set<string>();
  return lists.flat().filter((c) => !seen.has(c.name) && (seen.add(c.name), true));
}

export async function claudeCommands(o: { home: string; cwd: string; pluginDirs: string[] }): Promise<SlashCommand[]> {
  const builtins = CLAUDE_BUILTINS.map((c) => ({ ...c, source: "built-in" as const }));
  const project = o.cwd ? ancestors(o.cwd, o.home) : [];
  const lists = await Promise.all([
    skillsIn(join(o.home, ".claude/skills"), "", "personal"),
    commandsIn(join(o.home, ".claude/commands"), "", "personal"),
    ...project.flatMap((d) => [skillsIn(join(d, ".claude/skills"), "", "project"), commandsIn(join(d, ".claude/commands"), "", "project")]),
    ...(await plugins(o.home, o.cwd, o.pluginDirs)).flatMap((p) => [
      skillsIn(join(p.path, "skills"), `${p.name}:`, "plugin"),
      commandsIn(join(p.path, "commands"), `${p.name}:`, "plugin"),
    ]),
  ]);
  return unique([builtins, ...lists]);
}

/**
 * Codex's built-ins, and the skills it loads, typed as $name: the user's (~/.agents/skills, the deprecated
 * ~/.codex/skills it still reads, its bundled ~/.codex/skills/.system) and the project's (.agents/skills,
 * .codex/skills in cwd and each folder above it). Custom prompts (~/.codex/prompts) are gone from Codex: not read.
 */
export async function codexCommands(home: string, cwd = ""): Promise<SlashCommand[]> {
  const builtins = CODEX_BUILTINS.map((c) => ({ ...c, source: "built-in" as const }));
  const project = cwd ? ancestors(cwd, home) : [];
  const skills = await Promise.all([
    ...project.flatMap((d) => [skillsIn(join(d, ".agents/skills"), "", "project"), skillsIn(join(d, ".codex/skills"), "", "project")]),
    skillsIn(join(home, ".agents/skills"), "", "personal"),
    skillsIn(join(home, ".codex/skills"), "", "personal"),
    skillsIn(join(home, ".codex/skills/.system"), "", "built-in"),
  ]);
  return [...builtins, ...unique(skills).map((c) => ({ ...c, sigil: "$" as const }))];
}
