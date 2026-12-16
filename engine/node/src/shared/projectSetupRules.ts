// The rules for a project's setup (name, context folders, Linear projects). projectConfigUpdate stores a setup only
// as these rules normalise it and refuses one they find problems in. The Project setup form shows the same problems
// beside each field from its copy (packages/ui/src/shared/projectSetupRules.ts, kept in step by apps/desktop
// projectSetupParity.test.ts).

export const PROJECT_SETUP_LIMITS = {
  name: 128,
  path: 1024,
  repo: 140,
  prefix: 32,
  linearId: 128,
  linearName: 128,
} as const;

export interface ProjectSetupFolder {
  path: string;
  repo?: string;
  prefixes?: string[];
}

export interface ProjectSetupLinear {
  id: string;
  name?: string;
}

export interface ProjectSetupValue {
  name: string;
  folders: ProjectSetupFolder[];
  linear_projects: ProjectSetupLinear[];
}

/** Why a setup cannot be saved, keyed by field so each reason shows beside its input. */
export interface ProjectSetupProblems {
  name?: string;
  folders?: string;
  linearProjects?: string;
  folder: Record<number, { path?: string; repo?: string; prefixes?: string }>;
  linear: Record<number, { id?: string; name?: string }>;
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : undefined);
const tooLong = (limit: number, value: string) => `Use ${limit} characters or fewer (now ${value.length}).`;

/**
 * A folder path as it is stored: trimmed, with repeated and trailing slashes and "." segments removed, so
 * "/work/app/" and "/work//app" are the same folder as "/work/app". Null when the path is not absolute or climbs
 * with "..".
 */
export function folderPath(raw: string): string | null {
  const path = raw.trim();
  if (!path.startsWith("/")) return null;
  const parts = path.split("/").filter(part => part !== "" && part !== ".");
  if (parts.includes("..")) return null;
  return "/" + parts.join("/");
}

/**
 * Normalises a setup and lists what is wrong with it. The engine stores `value` only when there are no problems; the
 * form shows the problems as the person types. Values: names, IDs, repositories and paths trimmed, empty optional
 * fields dropped, repeated Linear prefixes in one folder merged. Problems: anything missing, malformed or too long, and
 * a folder or Linear project listed twice.
 */
export function projectSetup(input: { name: unknown; folders: unknown; linear_projects: unknown }): {
  value: ProjectSetupValue;
  problems: ProjectSetupProblems;
} {
  const problems: ProjectSetupProblems = { folder: {}, linear: {} };
  const name = text(input.name) ?? "";
  if (!name) problems.name = "Enter a project name.";
  else if (name.length > PROJECT_SETUP_LIMITS.name) problems.name = tooLong(PROJECT_SETUP_LIMITS.name, name);

  const folders: ProjectSetupFolder[] = [];
  const rawFolders = Array.isArray(input.folders) ? input.folders : [];
  if (!Array.isArray(input.folders)) problems.folders = "Expected a list of context folders.";
  else if (!rawFolders.length) problems.folders = "Add at least one context folder.";
  const seenPaths = new Map<string, number>();
  rawFolders.forEach((raw, i) => {
    const found: ProjectSetupProblems["folder"][number] = {};
    const folder: ProjectSetupFolder = { path: "" };
    if (!object(raw)) found.path = "Expected a folder with a path.";
    else {
      const extra = Object.keys(raw).filter(key => !["path", "repo", "prefixes"].includes(key));
      const typed = text(raw.path);
      const path = typed === undefined ? null : folderPath(typed);
      if (extra.length) found.path = `Unsupported folder field: ${extra.join(", ")}.`;
      else if (!typed) found.path = "Enter the folder's full path.";
      else if (path === null) found.path = typed.startsWith("/")
        ? "Use a full path without \"..\"."
        : "Use a full path that starts with /.";
      else if (path.length > PROJECT_SETUP_LIMITS.path) found.path = tooLong(PROJECT_SETUP_LIMITS.path, path);
      else if (seenPaths.has(path)) found.path = `Same folder as context folder ${seenPaths.get(path)! + 1}.`;
      else seenPaths.set(path, i);
      folder.path = path ?? typed ?? "";

      const repo = raw.repo === undefined ? "" : text(raw.repo);
      if (repo === undefined) found.repo = "Use owner/repository.";
      else if (repo.length > PROJECT_SETUP_LIMITS.repo) found.repo = tooLong(PROJECT_SETUP_LIMITS.repo, repo);
      else if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) found.repo = "Use owner/repository.";
      if (repo) folder.repo = repo;

      if (raw.prefixes !== undefined) {
        const list = Array.isArray(raw.prefixes) ? raw.prefixes : null;
        const prefixes = [...new Set((list ?? []).map(text).filter((p): p is string => Boolean(p)))];
        const bad = prefixes.filter(p => !/^[A-Z][A-Z0-9]*(?:-\d+)?$/.test(p));
        const long = prefixes.find(p => p.length > PROJECT_SETUP_LIMITS.prefix);
        if (!list || list.some(p => typeof p !== "string")) found.prefixes = "Expected a list of Linear team keys.";
        else if (long) found.prefixes = `Use ${PROJECT_SETUP_LIMITS.prefix} characters or fewer per prefix.`;
        else if (bad.length) found.prefixes = `Use Linear team keys such as APP (not ${bad.join(", ")}).`;
        if (prefixes.length) folder.prefixes = prefixes;
      }
    }
    folders.push(folder);
    if (Object.keys(found).length) problems.folder[i] = found;
  });

  const linear: ProjectSetupLinear[] = [];
  const rawLinear = Array.isArray(input.linear_projects) ? input.linear_projects : [];
  if (!Array.isArray(input.linear_projects)) problems.linearProjects = "Expected a list of Linear projects.";
  const seenIds = new Map<string, number>();
  rawLinear.forEach((raw, i) => {
    const found: ProjectSetupProblems["linear"][number] = {};
    const mapping: ProjectSetupLinear = { id: "" };
    if (!object(raw) || Object.keys(raw).some(key => !["id", "name"].includes(key))) {
      found.id = "Expected a Linear project ID and optional name.";
    } else {
      const id = text(raw.id) ?? "";
      if (!id) found.id = "Enter the Linear project ID.";
      else if (id.length > PROJECT_SETUP_LIMITS.linearId) found.id = tooLong(PROJECT_SETUP_LIMITS.linearId, id);
      else if (!/^[\w-]+$/.test(id)) found.id = "Use only letters, numbers, - and _.";
      else if (seenIds.has(id)) found.id = `Same project as Linear project ${seenIds.get(id)! + 1}.`;
      else seenIds.set(id, i);
      mapping.id = id;
      const label = raw.name === undefined ? "" : text(raw.name);
      if (label === undefined) found.name = "Expected text.";
      else if (label.length > PROJECT_SETUP_LIMITS.linearName) found.name = tooLong(PROJECT_SETUP_LIMITS.linearName, label);
      if (label) mapping.name = label;
    }
    linear.push(mapping);
    if (Object.keys(found).length) problems.linear[i] = found;
  });

  return { value: { name, folders, linear_projects: linear }, problems };
}

export function hasProjectSetupProblems(problems: ProjectSetupProblems): boolean {
  return Boolean(
    problems.name || problems.folders || problems.linearProjects || Object.keys(problems.folder).length || Object.keys(problems.linear).length,
  );
}

/** Every problem as one line each, named as the form names the field: the engine's refusal text. */
export function projectSetupProblemText(problems: ProjectSetupProblems): string {
  const lines: string[] = [];
  if (problems.name) lines.push("Project name: " + problems.name);
  if (problems.folders) lines.push("Context folders: " + problems.folders);
  if (problems.linearProjects) lines.push("Linear projects: " + problems.linearProjects);
  for (const [i, found] of Object.entries(problems.folder)) {
    const n = Number(i) + 1;
    if (found.path) lines.push(`Context folder ${n} path: ${found.path}`);
    if (found.repo) lines.push(`Context folder ${n} repository: ${found.repo}`);
    if (found.prefixes) lines.push(`Context folder ${n} Linear prefixes: ${found.prefixes}`);
  }
  for (const [i, found] of Object.entries(problems.linear)) {
    const n = Number(i) + 1;
    if (found.id) lines.push(`Linear project ${n} ID: ${found.id}`);
    if (found.name) lines.push(`Linear project ${n} name: ${found.name}`);
  }
  return lines.join("\n");
}
