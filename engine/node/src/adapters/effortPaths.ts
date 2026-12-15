import { homedir } from "node:os";
import { join } from "node:path";

// REX_EFFORT_HOME and REX_EFFORT_STATE overrides, including paths relative to ~.
function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

export const effortState = (home = homedir()) => expandHome(process.env.REX_EFFORT_STATE || "~/.local/state/rex-effort", home);
export const STATE_DIR = effortState();
export const effortHome = (home = homedir()) => expandHome(process.env.REX_EFFORT_HOME || "~/.rex-effort", home);

/** An effort's name as a single path segment (effort.py names its state dir after it). */
export function checkEffort(effort: unknown): string {
  if (typeof effort !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(effort)) throw new Error("effort: a name");
  return effort;
}
