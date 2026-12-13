// What a chat's file links may open, over IPC and the tailnet's HTTP bridge: a file the block can see (its cwd, its Git or jj
// workspace), the effort's state dir (reports, briefs, handoff) or ~/.rex-effort/prompts, symlinks resolved; never
// anything that looks like a secret. Uploads keep their own, narrower rule (uploads.ts).
import { checkoutOf } from "../../../../engine/node/src/engine/gitinfo.ts";
import { execFile } from "node:child_process";
import { open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { imageMime, isImageName, MAX_UPLOAD_BYTES } from "../../../../engine/node/src/shared/attachments.ts";
import type { FileText } from "../../../../engine/node/src/shared/effort.ts";
import { checkEffort, effortHome, STATE_DIR } from "../../../../engine/node/src/adapters/effortPaths.ts";

/** The most text readFile answers; a longer file comes back cut there, with truncated set. */
export const MAX_FILE_BYTES = 1 << 20;
/** The most paths one findFiles call takes. */
export const MAX_FIND = 200;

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
export async function fileRoots(effort: string, cwd: string, home = homedir(), state = STATE_DIR): Promise<string[]> {
  const [workspace, gitDir] = checkoutOf(cwd);
  const top = gitDir
    ? await promisify(execFile)("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { timeout: 5000 }).then(
        (r) => r.stdout.trim(),
        () => "",
      )
    : workspace ?? "";
  const realHome = await realpath(home).catch(() => home);
  const real = await Promise.all(
    [cwd, top === workspace ? top : ""].filter(Boolean).map((p) => realpath(p).catch(() => "")),
  );
  const own = real.filter((p) => p && !inside(realHome, p));
  const fixed = await Promise.all(
    [join(state, checkEffort(effort)), join(effortHome(home), "prompts")].map((p) => realpath(p).catch(() => "")),
  );
  return [...new Set([...own, ...fixed.filter(Boolean)])];
}

/**
 * `input` as a chat wrote it (absolute, `~/…`, or relative to `cwd`) → the real path of a regular file inside one of
 * `roots` that is not a secret. Throws why not.
 */
export async function resolveAllowed(input: unknown, cwd: string, roots: string[], home = homedir()): Promise<string> {
  if (typeof input !== "string" || !input || input.length > 4096 || input.includes("\0")) throw new Error("path: a file path");
  if (!isAbsolute(input) && !input.startsWith("~/") && !cwd) throw new Error(`${input}: no folder to resolve it in`);
  const abs = input.startsWith("~/") ? join(home, input.slice(2)) : resolve(cwd, input);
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
async function head(path: string, max: number): Promise<Buffer> {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(max);
    const { bytesRead } = await fh.read(buf, 0, max, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

const isBinary = (buf: Buffer) => buf.subarray(0, 8000).includes(0);

/** A file a link names: its text (the first MAX_FILE_BYTES), or an image as a data URL for a document's <img>. */
export async function readText(input: unknown, cwd: string, roots: string[], home = homedir()): Promise<FileText> {
  const path = await resolveAllowed(input, cwd, roots, home);
  const st = await stat(path);
  const mtime = st.mtime.toISOString();
  if (isImageName(path)) {
    if (st.size > MAX_UPLOAD_BYTES) throw new Error(`${input}: larger than ${MAX_UPLOAD_BYTES >> 20} MB`);
    const data = await head(path, st.size);
    return { path, kind: "image", text: `data:${imageMime(path)};base64,${data.toString("base64")}`, truncated: false, mtime };
  }
  const buf = await head(path, MAX_FILE_BYTES);
  if (isBinary(buf)) throw new Error(`${input}: not a text file`);
  return { path, kind: "text", text: buf.toString("utf8"), truncated: st.size > MAX_FILE_BYTES, mtime };
}

/** For each path: the real path when it is a text file readText would answer, else null. */
export async function findTexts(paths: unknown, cwd: string, roots: string[], home = homedir()): Promise<(string | null)[]> {
  if (!Array.isArray(paths) || paths.length > MAX_FIND) throw new Error(`paths: a list of at most ${MAX_FIND}`);
  return Promise.all(
    paths.map(async (p) => {
      try {
        const real = await resolveAllowed(p, cwd, roots, home);
        return isImageName(real) || isBinary(await head(real, 8000)) ? null : real;
      } catch {
        return null;
      }
    }),
  );
}
