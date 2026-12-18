import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { posix } from "node:path";
import { engineRecord, EngineError } from "../shared/engineProtocol.ts";

export type ProjectFoldersParams = { path: string | null };
type Folder = { name: string; path: string; repo: boolean };
export type ProjectFoldersResult = {
  path: string;
  parent: string | null;
  home: string;
  repo: boolean;
  folders: Folder[];
};

const absolute = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("/") && !value.includes("\0");
const lexical = (path: string): string => posix.resolve("/", path);
const parentOf = (path: string): string | null => path === "/" ? null : posix.dirname(path);
const visibleName = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && !value.startsWith(".") && !value.includes("/") && !value.includes("\0");
const hasCheckoutMarker = (path: string): boolean =>
  existsSync(posix.join(path, ".git")) || existsSync(posix.join(path, ".jj"));

export function validateProjectFoldersResult(
  value: unknown, { path }: ProjectFoldersParams, ownerHome: string,
): value is ProjectFoldersResult {
  if (!engineRecord(value) || Object.keys(value).length !== 5
    || !absolute(ownerHome) || (path !== null && !absolute(path))
    || value.home !== lexical(ownerHome)
    || value.path !== lexical(path ?? ownerHome)
    || value.parent !== parentOf(value.path)
    || typeof value.repo !== "boolean" || !Array.isArray(value.folders)) return false;

  const at = value.path;
  const seen = new Set<string>();
  for (const child of value.folders) {
    if (!engineRecord(child) || Object.keys(child).length !== 3
      || !visibleName(child.name) || seen.has(child.name)
      || child.path !== posix.join(at, child.name) || typeof child.repo !== "boolean") return false;
    seen.add(child.name);
  }
  return true;
}

/** Same one-level listing as Electron's listFolders, under this private owner's OS permissions. */
export async function projectFolders(params: ProjectFoldersParams, ownerHome = homedir()): Promise<ProjectFoldersResult> {
  if (params.path !== null && !absolute(params.path))
    throw new EngineError("invalid_request", "Expected an absolute owner path or null");
  if (!absolute(ownerHome))
    throw new EngineError("operation_failed", "The owner home is unavailable");

  const home = lexical(ownerHome);
  const path = lexical(params.path ?? home);
  const entries = await readdir(path, { withFileTypes: true }).catch(() => {
    throw new EngineError("operation_failed", "The folder could not be read on this owner");
  });
  const folders: Folder[] = [];
  for (const entry of entries) {
    if (!visibleName(entry.name)) continue;
    const child = posix.join(path, entry.name);
    const directory = entry.isDirectory() || (entry.isSymbolicLink()
      && await stat(child).then(info => info.isDirectory(), () => false));
    if (directory) folders.push({ name: entry.name, path: child, repo: hasCheckoutMarker(child) });
  }
  folders.sort((a, b) => a.name.localeCompare(b.name));
  const result = { path, parent: parentOf(path), home, repo: hasCheckoutMarker(path), folders };
  if (!validateProjectFoldersResult(result, params, ownerHome))
    throw new EngineError("operation_failed", "The owner produced an invalid folder listing");
  return result;
}
