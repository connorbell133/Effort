import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { localWorkspace } from "./localPaths.ts";
import { promisify } from "node:util";
import type { BlockDiff, DiffFile } from "@effort/ui/bridge";

const run = promisify(execFile);

/** Lines of one file's patch shown; whole hunks past it are left out. */
export const MAX_FILE_LINES = 3000;
/** Bytes of patch across all files; files past it are listed without their patch. */
export const MAX_TOTAL_BYTES = 3 << 20;
export const MAX_FILES = 500;
/** Untracked files: how many are read, and the largest one read. */
const MAX_UNTRACKED = 100;
const MAX_UNTRACKED_BYTES = 1 << 20;

/** `git diff` output, one DiffFile per `diff --git` section, with its counts and its patch cut to MAX_FILE_LINES. */
export function parsePatch(text: string): DiffFile[] {
  return text
    .split(/^(?=diff --git )/m)
    .filter((c) => c.startsWith("diff --git "))
    .map(fileOf)
    .filter((f) => ![f.path, f.old_path].some((p) => p?.toLowerCase().split("/").includes(".jj")));
}

function fileOf(chunk: string): DiffFile {
  const lines = chunk.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const first = lines.findIndex((l) => l.startsWith("@@"));
  const header = first < 0 ? lines : lines.slice(0, first);
  const field = (prefix: string) => header.find((l) => l.startsWith(prefix))?.slice(prefix.length).replace(/\t$/, "") ?? null;
  const side = (prefix: string) => {
    const v = field(prefix);
    return v === null || v === "/dev/null" ? null : v.slice(2); // "a/" or "b/"
  };
  let oldPath = field("rename from ") ?? side("--- ");
  let newPath = field("rename to ") ?? side("+++ ");
  if (oldPath === null && newPath === null) {
    // binary or mode only: "diff --git a/X b/X", the same path twice
    const h = lines[0]!.slice("diff --git ".length);
    oldPath = newPath = h.slice(2, 2 + (h.length - 5) / 2);
  }
  const status: DiffFile["status"] = header.some((l) => l.startsWith("new file mode"))
    ? "added"
    : header.some((l) => l.startsWith("deleted file mode"))
      ? "deleted"
      : field("rename from ") !== null
        ? "renamed"
        : "modified";
  const hunks: string[][] = [];
  let additions = 0;
  let deletions = 0;
  for (const l of first < 0 ? [] : lines.slice(first)) {
    if (l.startsWith("@@")) hunks.push([]);
    else if (l.startsWith("+")) additions++;
    else if (l.startsWith("-")) deletions++;
    hunks.at(-1)!.push(l);
  }
  const kept: string[] = [];
  for (const h of hunks) {
    if (kept.length + h.length > MAX_FILE_LINES) break;
    kept.push(...h);
  }
  const truncated = kept.length < hunks.reduce((n, h) => n + h.length, 0);
  return {
    path: (status === "deleted" ? oldPath : newPath) ?? oldPath ?? "",
    old_path: status === "renamed" ? oldPath : null,
    status,
    additions,
    deletions,
    binary: header.some((l) => l.startsWith("Binary files ") || l === "GIT binary patch"),
    patch: kept.length ? `${[...header, ...kept].join("\n")}\n` : "",
    truncated,
  };
}

/** At most MAX_FILES files and MAX_TOTAL_BYTES of patch: the rest listed without a patch, and a note saying so. */
export function capFiles(files: DiffFile[]): { files: DiffFile[]; note: string | null } {
  let budget = MAX_TOTAL_BYTES;
  const out = files.slice(0, MAX_FILES).map((f) => {
    if (f.patch.length <= budget) {
      budget -= f.patch.length;
      return f;
    }
    budget = 0;
    return { ...f, patch: "", truncated: true };
  });
  const notes = [
    files.length > MAX_FILES ? `${files.length - MAX_FILES} more files not listed` : "",
    out.some((f) => f.truncated) ? "some files are too large to show in full; their counts are complete" : "",
  ].filter(Boolean);
  return { files: out, note: notes.length ? `${notes.join("; ")}.` : null };
}

export const nothing = (note: string): BlockDiff => ({ source: null, base: null, branch: null, files: [], note });

/**
 * What the checkout at `cwd` changed: its branch against the merge-base with the default branch's remote, plus
 * uncommitted and untracked files. Read-only: no command here writes, and GIT_OPTIONAL_LOCKS=0 keeps `git diff` from
 * refreshing the index under the agent working there. An explicit recorded read in an enabled jj workspace compares @ with its parents.
 */
type ProjectContext = { projectKey: string; enabled: boolean } | null;

export async function checkoutDiff(cwd: string, recorded = false,
  project?: () => ProjectContext | Promise<ProjectContext>): Promise<BlockDiff | null> {
  const local = localWorkspace(cwd);
  if (!local) return null;
  const { root: workspace, git: hasGit } = local;
  const hasJj = !hasGit || (await stat(join(workspace, ".jj")).catch(() => null))?.isDirectory();
  const owner = hasJj ? await project?.() : null;
  const jj = owner ? { ...owner, colocated: !!hasGit } : undefined;
  if (!hasGit && !(jj?.enabled && recorded)) {
    return { ...nothing(!jj ? "No owning local project for this workspace." : jj.enabled
      ? "Select Recorded @ to read this workspace’s last snapshot." : "Enable Jujutsu in Project setup to read the recorded change."), jj };
  }
  if (jj?.enabled && recorded) {
    const result: BlockDiff = { jj, source: "jj", branch: null, base: null, files: [], note: null };
    try {
      // Explicit operation selection prevents jj from reconciling concurrent operation heads on a read.
      const { stdout } = await run("jj", ["--at-op=@", "--ignore-working-copy", "--no-pager", "--color=never", "diff", "--git", "-r", "@"], {
        cwd: workspace, timeout: 5000, maxBuffer: 32 << 20,
      });
      const { files, note } = capFiles(parsePatch(stdout));
      result.files = files;
      result.note = [files.length ? "" : "No changes in the last jj snapshot.", "Edits appear after jj snapshots them.", note].filter(Boolean).join(" ");
    } catch (error: any) {
      result.note = error.code === "ENOENT" ? "Install jj to read the last recorded change."
        : error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "The recorded jj change is too large to show."
        : error.killed ? "Reading the recorded jj change timed out."
        : /resolved to more than one operation/i.test(error.stderr ?? "") ? "This repository has multiple operation heads. The recorded jj change is ambiguous."
        : "Could not read the recorded jj change. " + String(error.stderr || error.message).trim().slice(0, 300);
    }
    return result;
  }
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
  const git = async (args: string[], dir = cwd, ok: number[] = [0]) => {
    try {
      return (await run("git", ["-c", "core.quotepath=off", "-c", "core.fsmonitor=false", ...args], { cwd: dir, env, maxBuffer: 32 << 20 })).stdout;
    } catch (e: any) {
      if (ok.includes(e.code) && typeof e.stdout === "string") return e.stdout as string;
      throw e;
    }
  };
  const root = (await git(["rev-parse", "--show-toplevel"]).catch(() => "")).trim();
  if (root !== workspace) return null;
  const at = (args: string[], ok?: number[]) => git(args, root, ok);
  const branch = (await at(["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "")).trim() || null;
  const remotes = (await at(["remote"])).split("\n").filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  let base: string | null = null;
  if (remote) {
    base = (await at(["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`]).catch(() => "")).trim() || null;
    for (const b of ["main", "master"])
      if (!base && (await at(["rev-parse", "--verify", "-q", `refs/remotes/${remote}/${b}`]).then(() => true, () => false))) base = `${remote}/${b}`;
  }
  const from = base ? (await at(["merge-base", base, "HEAD"]).catch(() => "")).trim() : "";
  const head = !!from || await at(["rev-parse", "--verify", "HEAD"]).then(() => true, () => false);
  const target = from || (head ? "HEAD" : (await at(["hash-object", "-t", "tree", "/dev/null"])).trim());
  const comparison = from ? `merge-base with ${base}` : head ? "HEAD" : "empty tree";
  const opts = ["--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "--src-prefix=a/", "--dst-prefix=b/"];
  const paths = ["--", ".", ":(exclude,icase,glob)**/.jj", ":(exclude,icase,glob)**/.jj/**"];
  let tracked: string;
  try {
    tracked = await at(["diff", ...opts, target, ...paths]);
  } catch (e: any) {
    if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return { ...nothing("The diff is too large to show."), source: "checkout", jj, comparison, base: from ? base : null, branch };
    throw e;
  }
  const untracked = (await at(["ls-files", "--others", "--exclude-standard", "-z", ...paths])).split("\0").filter(Boolean);
  const extra: DiffFile[] = [];
  for (const path of untracked.slice(0, MAX_UNTRACKED)) {
    const size = await stat(join(root, path)).then((s) => (s.isFile() ? s.size : -1), () => -1);
    if (size < 0) continue;
    if (size > MAX_UNTRACKED_BYTES) {
      extra.push({ path, old_path: null, status: "added", additions: 0, deletions: 0, binary: false, patch: "", truncated: true });
      continue;
    }
    extra.push(...parsePatch(await at(["diff", ...opts, "--no-index", "--", "/dev/null", path], [1])));
  }
  const { files, note } = capFiles([...parsePatch(tracked), ...extra]);
  const notes = [
    from ? "" : base ? `no common ancestor with ${base}: uncommitted changes only.` : "",
    untracked.length > MAX_UNTRACKED ? `${untracked.length - MAX_UNTRACKED} more untracked files not read.` : "",
    note ?? "",
  ].filter(Boolean);
  return { source: "checkout", jj, comparison, base: from ? base : null, branch, files, note: notes.length ? notes.join(" ") : null };
}
