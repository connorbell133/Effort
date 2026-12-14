import { statSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

export const effortHome = (home = homedir()) => expandHome(process.env.REX_EFFORT_HOME || "~/.rex-effort", home);
export const STATE_DIR = expandHome(process.env.REX_EFFORT_STATE || "~/.local/state/rex-effort", homedir());

/** Local file access accepts effort names that fit in a single state directory segment. */
export function checkEffort(effort: unknown): string {
  if (typeof effort !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(effort)) throw new Error("effort: a name");
  return effort;
}

/** Find the local workspace marker. Desktop reads never need the path behind a Git worktree's .git file. */
export function localWorkspace(cwd: string): { root: string; git: boolean } | null {
  if (!cwd || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return null;
  let directory = realpathSync(cwd);
  for (;;) {
    const git = statSync(join(directory, ".git"), { throwIfNoEntry: false });
    if (git?.isDirectory() || git?.isFile()) return { root: directory, git: true };
    if (statSync(join(directory, ".jj"), { throwIfNoEntry: false })?.isDirectory()) return { root: directory, git: false };
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}
