import { execFile } from "node:child_process";
import { lstat, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { BlockDiff, DiffFile } from "../shared/effort.ts";
import { validBlockDiffEffort, type BlockDiffParams, type BlockDiffReason, type BlockDiffResult } from "../shared/blockDiffProtocol.ts";
import { commandTimeout, withCommandDeadline } from "./commandDeadline.ts";
import { loadConfig, rawBlocks, sessions, type Bag } from "./core.ts";
import { checkoutOf } from "./gitinfo.ts";
import { roles } from "./model.ts";
import { jjDiffProject } from "./projectConfig.ts";
import { archived } from "./upkeep.ts";
import { capBlockDiffFiles, parseBlockDiffPatch } from "./blockDiffPatch.ts";
import { finishWorkerEnvironment } from "./workflowEnvironment.ts";

const execute = promisify(execFile);
const MAX_UNTRACKED = 100;
const MAX_UNTRACKED_BYTES = 1 << 20;
export const BLOCK_DIFF_TIMEOUT = 25_000;
const PATCH_BUFFER = 32 << 20;
const gitLocationVars = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_DIR", "GIT_GRAFT_FILE", "GIT_INDEX_FILE",
  "GIT_NAMESPACE", "GIT_OBJECT_DIRECTORY", "GIT_PREFIX", "GIT_QUARANTINE_PATH", "GIT_SHALLOW_FILE", "GIT_WORK_TREE",
] as const;

const ready = (diff: BlockDiff): BlockDiffResult => ({ status: "ready", diff });
const unavailable = (reason: BlockDiffReason, note: string, context?: Partial<BlockDiff>): BlockDiffResult => ({
  status: "unavailable", reason, diff: { source: null, base: null, branch: null, files: [], ...context, note },
});

function failed(error: unknown, operation: string, context?: Partial<BlockDiff>): BlockDiffResult {
  const { code, killed } = error as NodeJS.ErrnoException & { killed?: boolean };
  if (code === "ENOENT") return unavailable("tool_unavailable", `Install ${operation} to read this diff.`, context);
  if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || code === "ENOBUFS")
    return unavailable("too_large", "The diff is too large to show.", context);
  if (killed || code === "ETIMEDOUT" || (error instanceof Error && error.message === "The engine's preflight deadline expired."))
    return unavailable("timed_out", "Reading the diff timed out.", context);
  if (operation === "gh" && /auth login|not logged in|HTTP 40[13]/i.test(String((error as { stderr?: string }).stderr ?? "")))
    return unavailable("read_failed", "GitHub CLI could not authenticate on this host.", context);
  return unavailable("read_failed", "Could not read the diff on this host.", context);
}

function hostTarget(id: string) {
  const at = id.lastIndexOf("@");
  return at < 0 ? { id, host: "local" } : { id: id.slice(0, at), host: id.slice(at + 1) };
}

/**
 * Resolve a block on the owning engine. The transport can pass bare IDs after routing, or
 * supply its trusted local alias and use identically qualified IDs. No checkout path or PR
 * can come from the request.
 */
export async function prepareBlockDiff(target: BlockDiffParams, ownerHost = "local"): Promise<PreparedBlockDiff> {
  const effort = hostTarget(typeof target.effort === "string" ? target.effort : "");
  const block = hostTarget(typeof target.block === "string" ? target.block : "");
  if (!validBlockDiffEffort(effort.id) || !/^block:[\w-]{1,64}$/.test(block.id)
    || (target.recorded !== undefined && typeof target.recorded !== "boolean"))
    return unavailable("invalid_target", "Select an effort or live Rex session and an exact block ID.");
  if (effort.host !== ownerHost || block.host !== ownerHost)
    return unavailable("wrong_host", "This block belongs to another host.");

  try {
    const budget = commandTimeout(BLOCK_DIFF_TIMEOUT).timeout!;
    return await withCommandDeadline(Date.now() + budget, async () => {
      const cfg = loadConfig(effort.id, { allowPath: false });
      let blocks: Bag[] | undefined;
      try {
        const session = sessions().find(row => row.label === cfg.session || row.session_id === cfg.session);
        if (!cfg._path && !session)
          return unavailable("effort_unavailable", "The selected effort or Rex session is absent from this host.");
        blocks = session ? rawBlocks(session.session_id, cfg) : [];
      } catch {
        // Persisted archives remain readable when Rex is unavailable. Never infer closure from a failed inventory.
      }
      const live = blocks?.find(row => row.id === block.id);
      const closed = live || !cfg._path ? undefined
        : archived(cfg, blocks && new Set(blocks.map(row => row.id))).find(row => row.id === block.id);
      const row = live ?? closed;
      if (!row) return blocks
        ? unavailable("block_unavailable", "This block is absent from the selected effort.")
        : unavailable("inventory_unavailable", "Rex could not confirm this block on the owning host.");
      if (typeof row.cwd === "string" && isAbsolute(row.cwd)) {
        const result = await checkoutDiff(row.cwd, target.recorded === true, () => {
          try { return jjDiffProject(cfg, roles(cfg, blocks ?? []), row.cwd); }
          catch { return null; }
        });
        if (result) return result;
      }
      return closed ? archivedSelection(closed) : unavailable("checkout_unavailable", "Outside a Git or Jujutsu workspace.");
    });
  } catch (error) {
    return failed(error, "Git");
  }
}

export type ArchivedDiffSelection = {
  n: number;
  repo: string;
  host: string | null;
  state: string;
  base: string | null;
  branch: string | null;
};
export type PreparedBlockDiff = BlockDiffResult | { archivedPr: ArchivedDiffSelection };

function archivedSelection(block: Bag): PreparedBlockDiff {
  const pr = block.prs?.[0];
  if (!pr || !Number.isSafeInteger(pr.n) || pr.n <= 0 || typeof pr.repo !== "string"
    || !/^[A-Za-z0-9_][\w.-]*\/[A-Za-z0-9_.-]+$/.test(pr.repo))
    return unavailable("no_archived_pr", "Its worktree is gone and it has no recorded PR.");
  const base = typeof pr.url === "string" ? pr.url : null;
  const url = base ? URL.parse(base) : null;
  return { archivedPr: {
    n: pr.n,
    repo: pr.repo,
    host: url && (url.protocol === "https:" || url.protocol === "http:") ? url.host : null,
    state: typeof pr.state === "string" ? pr.state.toLowerCase() : "open",
    base,
    branch: typeof block.branch === "string" ? block.branch : null,
  } };
}

export async function readArchivedBlockDiff(pr: ArchivedDiffSelection, signal?: AbortSignal): Promise<BlockDiffResult> {
  const context = { source: "pr", base: pr.base, branch: pr.branch } as const;
  const host = process.env.GH_HOST?.trim().toLowerCase() || "github.com";
  if (pr.host && pr.host !== host)
    return unavailable("read_failed", "The recorded PR is on a different host from the configured GitHub CLI host.", context);
  // Only gh receives the owner's GitHub configuration. Git, jj and Rex workers use the standard environment.
  const env = {
    ...finishWorkerEnvironment(), GH_PROMPT_DISABLED: "1", GH_PAGER: "",
    GH_CONFIG_DIR: process.env.GH_CONFIG_DIR, GH_HOST: process.env.GH_HOST,
    GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_ENTERPRISE_TOKEN: process.env.GH_ENTERPRISE_TOKEN, GITHUB_ENTERPRISE_TOKEN: process.env.GITHUB_ENTERPRISE_TOKEN,
  };
  try {
    const { stdout } = await execute("gh", ["pr", "diff", String(pr.n), "--repo", host + "/" + pr.repo, "--color=never"], {
      env, maxBuffer: PATCH_BUFFER, signal, ...commandTimeout(BLOCK_DIFF_TIMEOUT), killSignal: "SIGKILL",
    });
    return ready({ ...context, ...capBlockDiffFiles(parseBlockDiffPatch(stdout)) });
  } catch (error) {
    return failed(error, "gh", context);
  }
}

/** Read both live and archived outcomes in one process when the caller already isolates execution. */
export function readBlockDiff(target: BlockDiffParams, ownerHost = "local") {
  return withCommandDeadline(Date.now() + BLOCK_DIFF_TIMEOUT, async () => {
    const result = await prepareBlockDiff(target, ownerHost);
    return "archivedPr" in result ? readArchivedBlockDiff(result.archivedPr) : result;
  });
}

type JjProject = { projectKey: string; enabled: boolean } | null;

async function recordedDiff(workspace: string, jj: NonNullable<BlockDiff["jj"]>): Promise<BlockDiffResult> {
  const context = { jj, source: "jj", branch: null, base: null } as const;
  try {
    // An explicit operation and --ignore-working-copy prevent reconciliation and snapshots during a read.
    const { stdout } = await execute("jj", ["--at-op=@", "--ignore-working-copy", "--no-pager", "--color=never", "diff", "--git", "-r", "@"], {
      cwd: workspace, maxBuffer: PATCH_BUFFER, ...commandTimeout(5000),
    });
    const { files, note } = capBlockDiffFiles(parseBlockDiffPatch(stdout));
    return ready({
      ...context, files,
      note: [files.length ? "" : "No changes in the last jj snapshot.", "Edits appear after jj snapshots them.", note].filter(Boolean).join(" "),
    });
  } catch (error) {
    // jj reports this case itself. It cannot be represented as an empty diff.
    if (/resolved to more than one operation/i.test(String((error as { stderr?: string }).stderr ?? "")))
      return unavailable("jj_ambiguous", "This repository has multiple operation heads. The recorded jj change is ambiguous.", context);
    return failed(error, "jj", context);
  }
}

async function checkoutDiff(cwd: string, recorded: boolean, project: () => JjProject): Promise<BlockDiffResult | null> {
  const [workspace, gitDir] = checkoutOf(cwd);
  if (!workspace) return null;
  const hasJj = !gitDir || await stat(join(workspace, ".jj")).then(info => info.isDirectory(), () => false);
  const owner = hasJj ? project() : null;
  const jj = owner ? { ...owner, colocated: !!gitDir } : undefined;
  if (jj?.enabled && recorded) return recordedDiff(workspace, jj);
  if (!gitDir) {
    if (!jj) return unavailable("project_unavailable", "No owning local project for this workspace.");
    return jj.enabled
      ? unavailable("recorded_change_required", "Select Recorded @ to read this workspace’s last snapshot.", { jj })
      : unavailable("jj_disabled", "Enable Jujutsu in Project setup to read the recorded change.", { jj });
  }
  return gitDiff(workspace, jj);
}

async function gitDiff(workspace: string, jj: BlockDiff["jj"]): Promise<BlockDiffResult | null> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
  // A service started from a shell can inherit Git's current repository or index.
  for (const variable of gitLocationVars) delete env[variable];
  const git = async (args: string[], allowDifference = false): Promise<string> => {
    try {
      return (await execute("git", ["-c", "core.quotepath=off", "-c", "core.fsmonitor=false", ...args], {
        cwd: workspace, env, maxBuffer: PATCH_BUFFER, ...commandTimeout(),
      })).stdout;
    } catch (error) {
      const child = error as { code?: unknown; stdout?: string };
      if (allowDifference && child.code === 1 && typeof child.stdout === "string") return child.stdout;
      throw error;
    }
  };
  const ref = async (...args: string[]) => {
    try { return (await git(args)).replace(/\r?\n$/, "") || null; }
    catch (error) {
      if (typeof (error as { code?: unknown }).code === "number") return null;
      throw error;
    }
  };
  const context: Omit<BlockDiff, "files" | "note"> = { source: "checkout", base: null, branch: null, jj };
  try {
    if (await ref("rev-parse", "--show-toplevel") !== workspace) return null;
    context.branch = await ref("symbolic-ref", "--quiet", "--short", "HEAD");
    const remotes = (await git(["remote"])).split("\n").filter(Boolean);
    const remote = remotes.includes("origin") ? "origin" : remotes[0];
    let base: string | null = null;
    if (remote) {
      base = await ref("symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`);
      for (const name of ["main", "master"]) {
        if (!base && await ref("rev-parse", "--verify", "-q", `refs/remotes/${remote}/${name}`)) base = `${remote}/${name}`;
      }
    }
    const mergeBase = base && await ref("merge-base", "HEAD", base);
    const head = mergeBase || await ref("rev-parse", "--verify", "HEAD");
    const target = head || (await git(["hash-object", "-t", "tree", "/dev/null"])).trim();
    context.base = mergeBase ? base : null;
    context.comparison = mergeBase ? `merge-base with ${base}` : head ? "HEAD" : "empty tree";
    const opts = ["--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "--src-prefix=a/", "--dst-prefix=b/"];
    const paths = ["--", ".", ":(exclude,icase,glob)**/.jj", ":(exclude,icase,glob)**/.jj/**"];
    const tracked = await git(["diff", ...opts, target, ...paths]);
    const untracked = (await git(["ls-files", "--others", "--exclude-standard", "-z", ...paths])).split("\0").filter(Boolean).sort();
    const extra: DiffFile[] = [];
    for (const path of untracked.slice(0, MAX_UNTRACKED)) {
      const info = await lstat(join(workspace, path)).catch(() => null);
      if (!info?.isFile() && !info?.isSymbolicLink()) continue;
      if (info.size > MAX_UNTRACKED_BYTES) {
        extra.push({ path, old_path: null, status: "added", additions: 0, deletions: 0, binary: false, patch: "", truncated: true });
      } else {
        // A file literally named "-" must not make Git read stdin.
        const output = await git(["diff", ...opts, "--no-index", "--", "/dev/null", path === "-" ? "./-" : path], true);
        for (const file of parseBlockDiffPatch(output)) extra.push({ ...file, path });
      }
    }
    const { files, note } = capBlockDiffFiles([...parseBlockDiffPatch(tracked), ...extra]);
    const notes = [
      !mergeBase && base ? `No common ancestor with ${base}. Showing uncommitted changes only.` : "",
      untracked.length > MAX_UNTRACKED ? `${untracked.length - MAX_UNTRACKED} more untracked files were left unread.` : "",
      note ?? "",
    ].filter(Boolean);
    return ready({ ...context, files, note: notes.length ? notes.join(" ") : null });
  } catch (error) {
    return failed(error, "Git", context);
  }
}
