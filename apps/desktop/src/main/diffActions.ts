import type { ArchivedBlock, Block, BlockDiff, ProjectConfig } from "@effort/ui/bridge";
import type { ProjectSelection } from "@effort/ui/project-open";
import type { cli as runCli } from "./cli.ts";
import { capFiles, checkoutDiff, nothing, parsePatch } from "./diff.ts";

type DiffDependencies = {
  effortBlock(effort: string, id: string): Promise<{ block: Block | ArchivedBlock; host: string; archived: boolean }>;
  projectConfig(effort: string): Promise<ProjectConfig>;
  inspectCheckout(cwd: string): Promise<ProjectSelection>;
  cli: typeof runCli;
};

export function createDiffAction({ effortBlock, projectConfig, inspectCheckout, cli }: DiffDependencies) {
  // A closed block's PR diff, by url: a merged or closed PR never changes; an open one is asked again after a minute.
  const prDiffs = new Map<string, { at: number; diff: BlockDiff }>();

  /**
   * What a block changed: read-only git in its own folder, as the effort's board (or archive) has it; the caller names
   * only the effort and the block. A closed block whose worktree is gone: its PR's diff.
   */
  return async function blockDiff(effort: string, blockId: string, recorded = false): Promise<BlockDiff> {
    if (typeof effort !== "string" || typeof blockId !== "string" || !effort || !blockId) throw new Error("diff: effort and block id");
    const { block, host, archived } = await effortBlock(effort, blockId);
    if (host !== "local") return nothing("This block runs on another host.");
    const own = block.cwd ? await checkoutDiff(block.cwd, recorded === true, async () => {
      try {
        const [project, workspace] = await Promise.all([
          projectConfig(effort),
          inspectCheckout(block.cwd),
        ]);
        return project.host === "local" && project.key === workspace.key
          ? { projectKey: project.key, enabled: project.jj_enabled === true }
          : null;
      } catch {
        return null;
      }
    }) : null;
    if (own || !archived) return own ?? nothing("Outside a Git or Jujutsu workspace.");
    const pr = block.prs[0];
    if (!pr) return nothing("Its worktree is gone and it has no PR.");
    const hit = prDiffs.get(pr.url);
    if (hit && (pr.state !== "open" || Date.now() - hit.at < 60_000)) return hit.diff;
    const { files, note } = capFiles(parsePatch(await cli("gh", "pr", "diff", String(pr.n), "--repo", pr.repo, "--color=never")));
    const diff: BlockDiff = { source: "pr", base: pr.url, branch: block.branch ?? null, files, note };
    prDiffs.set(pr.url, { at: Date.now(), diff });
    return diff;
  };
}
