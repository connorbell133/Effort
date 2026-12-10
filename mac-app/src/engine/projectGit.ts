import { execFileSync, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { topLevel, jjOnly } from "./gitinfo.ts";

/** The dashboard may offer an empty base commit only at this exact local project root. */
export function projectGitState(root: string): "plain" | "unborn" | "ready" | "workspace" {
  const top = topLevel(root);
  if (!top) return "plain";
  if (top !== realpathSync(root) || jjOnly(root)) return "workspace";
  const rev = spawnSync("git", ["-C", root, "rev-parse", "--verify", "HEAD^{commit}"], { encoding: "utf8" });
  if (rev.status === 0) return "ready";
  // Distinguish an unborn branch from an unreadable or corrupt repository.
  const refs = execFileSync("git", ["-C", root, "for-each-ref", "--count=1", "--format=%(refname)"], { encoding: "utf8" });
  return refs.trim() ? "workspace" : "unborn";
}

export function initializeProjectGit(root: string) {
  const state = projectGitState(root);
  if (state === "ready") return;
  if (state === "workspace") throw Error("Open this workspace in its version control tool to choose a base commit.");
  const runGit = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore","pipe","pipe"] });
  if (state === "plain") runGit("init", "-q");
  // An explicit empty tree keeps untracked and staged work intact, including files staged in another window.
  const tree = execFileSync("git", ["-C", root, "mktree"], { input: "", encoding: "utf8" }).trim();
  const commit = runGit("commit-tree", tree, "-m", "Initial commit").trim();
  runGit("update-ref", "HEAD", commit, "0".repeat(commit.length));
}
