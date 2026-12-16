import { effortKey, NEW_EFFORT_NAME, NEW_EFFORT_RULE, type EffortHome, type EffortSummary } from "../../shared/effort.ts";

/**
 * The project New effort was opened for, from the sidebar's project key: JSON `[host, projectKey]`, where a projectKey
 * is JSON `[project host, root]` (or, from older summaries, the root itself). Null for no project or a key it can't read.
 */
export function newEffortProject(key: string | undefined): { key: string; host: string; projectKey: string; root: string } | null {
  if (!key) return null;
  try {
    const outer: unknown = JSON.parse(key);
    if (!Array.isArray(outer) || typeof outer[0] !== "string" || typeof outer[1] !== "string") return null;
    const [host, projectKey] = outer as [string, string];
    let root = projectKey;
    try {
      const inner: unknown = JSON.parse(projectKey);
      if (Array.isArray(inner) && typeof inner[1] === "string") root = inner[1];
    } catch { /* a legacy projectKey is the checkout root */ }
    return root.startsWith("/") ? { key, host, projectKey, root: root.replace(/(.)\/+$/, "$1") } : null;
  } catch {
    return null;
  }
}

/**
 * The working directory New effort starts with: the chosen project's root, when it is on the host that starts the
 * effort (New effort starts it locally); otherwise empty, for the person to type or pick.
 */
export function newEffortDir(project: ReturnType<typeof newEffortProject>): string {
  return project && project.host === "local" ? project.root : "";
}

/**
 * Where existing efforts work, most recent first: each orchestrator's folder, then its shells' and services'. Burst
 * worktrees are left out: they go when their PR merges. With a project chosen, its root and the folders of its own
 * efforts (`mine`, by effort name) come first, so another project's checkout is never the first offered.
 */
export function recentCheckouts(homes: EffortHome[], max = 8, project?: { root: string; mine: ReadonlySet<string> }): string[] {
  const rows = homes.flatMap((h) =>
    h.blocks
      .filter((b) => b.cwd && (b.id === h.orchestrator || b.role === "shell" || b.role === "service"))
      .map((b) => ({ cwd: b.cwd.replace(/\/+$/, ""), mine: !!project?.mine.has(h.name), orch: b.id === h.orchestrator, since: b.since ?? "" })),
  );
  rows.sort((a, b) => Number(b.mine) - Number(a.mine) || Number(b.orch) - Number(a.orch) || b.since.localeCompare(a.since));
  return [...new Set([...(project ? [project.root] : []), ...rows.map((r) => r.cwd)])].slice(0, max);
}

/**
 * The folders the Working directory offers for what it holds: all of them while it is empty or holds one of them (a
 * pre-filled or picked folder, so the others stay one click away), else those that contain what was typed.
 */
export function folderOptions(checkouts: readonly string[], dir: string): string[] {
  const typed = dir.trim().toLowerCase();
  if (!typed || checkouts.includes(dir.replace(/(.)\/+$/, "$1"))) return [...checkouts];
  return checkouts.filter((c) => c.toLowerCase().includes(typed));
}

/**
 * Why `name` can't be a new effort, before asking the CLI (which checks again); null when it can. `starting` is the
 * name this form has sent to be started: the portfolio lists that effort as soon as the engine announces it, while the
 * start is still running, and it is the form's own effort, not another one holding the name.
 */
export function newEffortProblem(name: string, efforts: EffortSummary[], starting: string | null = null): string | null {
  if (!name) return null; // nothing typed yet
  if (name !== name.trim() || !NEW_EFFORT_NAME.test(name)) return NEW_EFFORT_RULE;
  if (name === starting) return null;
  // The engine's rule (effortKey): names that differ only in case, spaces or punctuation are one effort (EFT-343).
  const key = effortKey(name);
  const owner = efforts.find((e) => effortKey(e.session) === key || effortKey(e.name) === key);
  // An archived effort keeps its name and there is no unarchive: say whose it is and what frees it.
  if (owner?.archived)
    return `${name} belongs to the archived effort ${owner.session}. Choose another name, or remove ~/.rex-effort/efforts/${owner.name}.json and its state folder to free it (this deletes its archived chats).`;
  if (owner) return owner.session === name ? `${name} is taken.` : `${name} is taken: it differs from ${owner.session} only in case, spaces or punctuation.`;
  return null;
}

/**
 * The folder error a failed start means, shown under the Working directory until the path changes; null for any other
 * failure. The desktop app says "<dir> is not a directory"; the engine, for the browser, "Choose an existing project directory."
 */
export function dirFailure(error: unknown): string | null {
  return /is not a directory|existing project directory|folder_unavailable/i.test(String(error))
    ? "No folder at this path. Choose an existing directory."
    : null;
}

/**
 * Why Start effort is off, in the order the form is filled; null when it can start. A problem the form already shows
 * under its field (a bad name or path) is not repeated.
 */
export function startBlocker(f: {
  name: string; dir: string; fieldProblem: boolean; canStart: boolean; needsModel: boolean; picked: boolean;
}): string | null {
  if (!f.canStart) return "Starting an effort is not available here.";
  if (f.fieldProblem) return "Fix the field marked above.";
  if (!f.name) return "Name the effort to start it.";
  if (!f.dir) return "Choose a working directory to start it.";
  if (f.needsModel && !f.picked) return "Choose the orchestrator's model to start it.";
  return null;
}
