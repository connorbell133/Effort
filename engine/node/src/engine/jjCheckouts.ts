import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";

function runJj(path: string, ...args: string[]) {
  const result = spawnSync("jj", ["--color=never", ...args], {
    cwd: path, encoding: "utf8", timeout: 60_000, maxBuffer: 8 << 20,
  });
  if (result.status !== 0) {
    const reason = result.error?.message ?? result.stderr.trim();
    throw Error((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" ? "Install Jujutsu (jj) to manage this workspace." : reason);
  }
  return { out: result.stdout.trimEnd(), err: result.stderr };
}

export const jj = (path: string, ...args: string[]) => runJj(path, ...args).out;

export function revisions(path: string, revset: string, ...options: string[]): string[] {
  return jj(path, ...options, "log", "--no-graph", `--revisions=${revset}`, "-T", 'commit_id ++ "\\n"')
    .split("\n").filter(Boolean);
}

export function revision(path: string, revset = "@", ...options: string[]): string {
  const ids = revisions(path, revset, ...options);
  if (ids.length !== 1) throw Error(`${revset} must identify one Jujutsu change (found ${ids.length}).`);
  return ids[0]!;
}

export function jjWorkspaces(path: string) {
  return jj(path, "--ignore-working-copy", "workspace", "list", "-T", 'json(name) ++ "\\t" ++ json(root) ++ "\\t" ++ target.commit_id() ++ "\\n"')
    .split("\n").filter(Boolean).map((line) => {
      const [name, root, head] = line.split("\t");
      return { name: JSON.parse(name!) as string, path: JSON.parse(root!) as string, head: head! };
    });
}

export function workspaceName(path: string): string {
  const root = realpathSync(path);
  const workspace = jjWorkspaces(path).find((entry) => entry.path === root);
  if (!workspace) throw Error(`${path} is not a registered Jujutsu workspace.`);
  return workspace.name;
}

export const jjPaths = (path: string, from: string, to: string) =>
  jj(path, "--ignore-working-copy", "diff", `--from=${from}`, `--to=${to}`, "--name-only").split("\n").filter(Boolean);

/** Every changed path relative to the workspace root, including both sides of a rename. */
export function jjChangePaths(path: string, rev: string): string[] {
  const template = 'if(status == "renamed", json(source.path()) ++ "\\n") ++ json(path) ++ "\\n"';
  const output = jj(path, "--ignore-working-copy", "diff", `--revisions=${rev}`, "--template", template);
  return [...new Set(output.split("\n").filter(Boolean).map((line) => JSON.parse(line) as string))];
}

export function jjExactFile(path: string): string {
  const escaped = path.replace(/["\\\x00-\x1f]/g, (ch) =>
    ch === '"' || ch === "\\" ? "\\" + ch : "\\x" + ch.charCodeAt(0).toString(16).padStart(2, "0"),
  );
  return `root-file:"${escaped}"`;
}

/** Snapshot an up-to-date workspace. A stale workspace is recovered only by an explicitly requested catch-up. */
export const snapshot = (path: string) => revision(path);

export function refreshJjWorkspace(path: string): string {
  jj(path, "workspace", "update-stale");
  const head = snapshot(path);
  if (revisions(path, "@ & divergent()", "--ignore-working-copy").length)
    throw Error(`${path} has divergent working-copy changes. Inspect both versions with jj log -r 'divergent()' and reconcile them before retrying.`);
  return head;
}

/** A preview is an unintegrated operation and leaves both working copies available for conflict resolution. */
export function jjApply(path: string, args: string[], allowConflicts: boolean) {
  const opHead = () => jj(path, "--ignore-working-copy", "op", "log", "--no-graph", "-n", "1", "-T", "id");
  const before = opHead();
  const preview = runJj(path, "--ignore-working-copy", "--no-integrate-operation", ...args);
  const operation = preview.err.match(/--no-integrate-operation was requested: ([0-9a-f]+)\b/)?.[1];
  if (!operation) throw Error("Jujutsu did not return a preview. Use a version with --no-integrate-operation (0.48 or newer).");
  const conflicts = revisions(path, "@ & conflicts()", `--at-op=${operation}`);
  if (conflicts.length && !allowConflicts) return { applied: false, conflicts };
  if (opHead() !== before) throw Error("The Jujutsu repository changed during preview. Retry the operation.");
  jj(path, "op", "integrate", operation);
  jj(path, "workspace", "update-stale");
  return { applied: true, conflicts };
}
