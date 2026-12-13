import { homedir } from "node:os";
import { join } from "node:path";

function homePath(path: string, home = homedir()): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

export const effortHome = () => homePath(process.env.REX_EFFORT_HOME || "~/.rex-effort");
export const stateDir = () => homePath(process.env.REX_EFFORT_STATE || "~/.local/state/rex-effort");
