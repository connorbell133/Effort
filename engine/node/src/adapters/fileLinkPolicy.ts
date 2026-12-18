// Shared owner-side path policy. The independently packaged desktop includes a generated copy.
import { execFile } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { checkEffort, effortHome, STATE_DIR } from "./effortPaths.ts";

/** Find the local workspace marker. Desktop reads never need the path behind a Git worktree's .git file. */
function localWorkspace(cwd: string): { root: string; git: boolean } | null {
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

/** The most text readFile answers; a longer file comes back cut there, with truncated set. */
export const MAX_FILE_BYTES = 1 << 20;

const SECRET_DIRS = new Set([".ssh", ".aws", ".gnupg", ".git", ".jj"]);
const SECRET_NAME = /^(\.env|id_(rsa|dsa|ecdsa|ed25519)|credentials|\.netrc$)|\.(pem|key)$/;

/** A path that may hold a secret: .env*, keys, credentials*, or anything under .ssh, .aws, .gnupg or VCS metadata. */
export function isSecretPath(path: string): boolean {
  const parts = path.toLowerCase().split(sep); // APFS ignores case: .SSH is .ssh
  return parts.some((p) => SECRET_DIRS.has(p)) || SECRET_NAME.test(parts.at(-1) ?? "");
}

const inside = (path: string, root: string) => {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel.split(sep)[0] !== "..";
};

/**
 * The folders a block's file links may reach, real paths: its cwd and that checkout's top, the effort's state dir and
 * the user's prompts. A cwd at the home folder or above it is no root: it would open every dotfile in it.
 */
export async function fileRoots(
  effort: string, cwd: string, home = homedir(), state = STATE_DIR, canonicalOnly = false,
): Promise<string[]> {
  const root = async (path: string) => {
    const real = await realpath(path).catch(() => "");
    return canonicalOnly && real !== resolve(path) ? "" : real;
  };
  const workspaceCwd = canonicalOnly && cwd ? await root(cwd) : cwd;
  const workspace = localWorkspace(workspaceCwd);
  const top = workspace?.git
    ? await promisify(execFile)("git", ["-C", workspaceCwd, "rev-parse", "--show-toplevel"], { timeout: 5000 }).then(
        (r) => r.stdout.trim(),
        () => "",
      )
    : workspace?.root ?? "";
  const realHome = await realpath(home).catch(() => home);
  const real = await Promise.all(
    [workspaceCwd, top === workspace?.root ? top : ""].filter(Boolean).map(root),
  );
  const own = real.filter((p) => p && !inside(realHome, p));
  const fixed = await Promise.all(
    [join(state, checkEffort(effort)), join(effortHome(home), "prompts")].map(root),
  );
  return [...new Set([...own, ...fixed.filter(Boolean)])];
}

export function fileLinkPath(input: unknown, cwd: string, home = homedir()): string {
  if (typeof input !== "string" || !input || input.length > 4096 || input.includes("\0")) throw new Error("path: a file path");
  if (!isAbsolute(input) && !input.startsWith("~/") && !cwd) throw new Error(`${input}: no folder to resolve it in`);
  return input.startsWith("~/") ? join(home, input.slice(2)) : resolve(cwd, input);
}

/** Resolve a link to a regular file inside the owner's approved roots. */
export async function resolveAllowed(input: unknown, cwd: string, roots: string[], home = homedir()): Promise<string> {
  const abs = fileLinkPath(input, cwd, home);
  if (isSecretPath(abs)) throw new Error(`${input}: refused (may hold a secret)`);
  // Missing: said only inside the block's folders, so a probe learns nothing about what exists elsewhere.
  const real = await realpath(abs).catch(() => {
    throw new Error(roots.some((r) => inside(abs, r)) ? `${input}: no such file` : `${input}: outside the block's folders`);
  });
  if (isSecretPath(real)) throw new Error(`${input}: refused (may hold a secret)`);
  if (!roots.some((r) => inside(real, r))) throw new Error(`${input}: outside the block's folders`);
  if (!(await stat(real)).isFile()) throw new Error(`${input}: not a file`);
  return real;
}

/** Up to `max` bytes from the start of a file. */
export async function head(path: string, max: number): Promise<Buffer> {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(max);
    const { bytesRead } = await fh.read(buf, 0, max, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export const isBinary = (buf: Buffer) => buf.subarray(0, 8000).includes(0);
