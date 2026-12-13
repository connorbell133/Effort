// The folders of this host, for choosing a project's checkout from another machine: one level at a time.
import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { FolderList } from "../../../../engine/node/src/shared/effort.ts";

/** The folders in `path` (absolute; none: the home folder), hidden ones left out. `repo` marks a checkout. */
export async function listFolders(path?: string | null, home = homedir()): Promise<FolderList> {
  if (path != null && (typeof path !== "string" || !path.startsWith("/"))) throw new Error("folders: an absolute path on this host");
  const at = resolve(path || home);
  const entries = await readdir(at, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    throw new Error(e.code === "ENOENT" || e.code === "ENOTDIR" ? `${at} is not a folder on this host` : e.code === "EACCES" || e.code === "EPERM" ? `${at} cannot be read on this host` : e.message);
  });
  const names = await Promise.all(entries.filter((e) => !e.name.startsWith(".")).map(async (e) =>
    e.isDirectory() || (e.isSymbolicLink() && (await stat(join(at, e.name)).then((s) => s.isDirectory(), () => false))) ? e.name : null));
  const repo = (dir: string) => existsSync(join(dir, ".git")) || existsSync(join(dir, ".jj"));
  return {
    path: at,
    parent: dirname(at) === at ? null : dirname(at),
    home,
    repo: repo(at),
    folders: names.filter((n): n is string => n !== null).sort((a, b) => a.localeCompare(b)).map((name) => ({ name, path: join(at, name), repo: repo(join(at, name)) })),
  };
}
