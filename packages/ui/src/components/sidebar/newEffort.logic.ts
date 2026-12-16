import { NEW_EFFORT_NAME, NEW_EFFORT_RULE, type EffortHome, type EffortSummary } from "../../shared/effort.ts";

/**
 * Where existing efforts work, most recent first: each orchestrator's folder, then its shells' and services'. Burst
 * worktrees are left out: they go when their PR merges.
 */
export function recentCheckouts(homes: EffortHome[], max = 8): string[] {
  const rows = homes.flatMap((h) =>
    h.blocks
      .filter((b) => b.cwd && (b.id === h.orchestrator || b.role === "shell" || b.role === "service"))
      .map((b) => ({ cwd: b.cwd.replace(/\/+$/, ""), orch: b.id === h.orchestrator, since: b.since ?? "" })),
  );
  rows.sort((a, b) => Number(b.orch) - Number(a.orch) || b.since.localeCompare(a.since));
  return [...new Set(rows.map((r) => r.cwd))].slice(0, max);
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
  const config = name.replace(/[^A-Za-z0-9_.-]+/g, "-");
  const owner = efforts.find((e) => e.session === name || e.name === config || e.name === name);
  // An archived effort keeps its name and there is no unarchive: say whose it is and what frees it.
  if (owner?.archived)
    return `${name} belongs to the archived effort ${owner.session}. Choose another name, or remove ~/.rex-effort/efforts/${owner.name}.json and its state folder to free it (this deletes its archived chats).`;
  if (owner) return `${name} is taken.`;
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
