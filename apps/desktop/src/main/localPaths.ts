import { homedir } from "node:os";
import { join } from "node:path";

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
