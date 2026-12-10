import { createHash } from "node:crypto";
import { linearCredential } from "../node/linearCredential.ts";
import type { ProjectActivity, ProjectConfig } from "../shared/effort.ts";
import { githubHistory } from "./activityGithub.ts";
import { linearHistory } from "./activityLinear.ts";
import { configFiles, loadConfig, loadState, type Bag } from "./core.ts";
import { repoOf } from "./gitinfo.ts";
import { AmbiguousProject, projectConfig, projectIdentity, withProjectResolution } from "./projectConfig.ts";

const day = 86_400_000;
const cache = new Map<string, { at: number; result: Promise<ProjectActivity> }>();
let credentialGeneration = 0;
export function clearActivityCache() {
  credentialGeneration++;
  cache.clear();
}

async function pooled<T, R>(items: T[], read: (item: T) => Promise<R>): Promise<R[]> {
  let next = 0;
  const results: R[] = [];
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await read(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
  return results;
}

/** The snapshot's end travels with cached rows, including concurrent callers crossing a refresh. */
export async function activitySnapshot(project: ProjectConfig, now = Date.now(), github = githubHistory, linear = linearHistory) {
  if (project.host !== "local") throw Error("Project activity is unavailable for remote hosts.");
  const mappedRepos = new Map<string, string>();
  for (const folder of project.folders) {
    const repo = folder.repo ?? repoOf(folder.path)[1];
    if (repo && !mappedRepos.has(repo.toLowerCase())) mappedRepos.set(repo.toLowerCase(), repo);
  }
  const repos = [...mappedRepos.values()].sort();
  const mappings = [...new Map(project.linear_projects.map(p => [p.id, p])).values()];
  const generation = credentialGeneration;
  const token = mappings.length ? await linearCredential.read().catch(() => undefined) : undefined;
  const fingerprint = token ? createHash("sha256").update(token).digest("hex") : "";
  const start = new Date(Math.floor(now / day) * day - 27 * day).toISOString();
  const end = new Date(now).toISOString();
  const key = JSON.stringify([project.key, start, repos, mappings, fingerprint]);
  const saved = cache.get(key);
  if (saved && generation === credentialGeneration && now - saved.at >= 0 && now - saved.at < 300_000) return saved.result;
  const signal = AbortSignal.timeout(20_000);
  const result = Promise.all([
    pooled(repos, repo => github(repo, start, end, signal)),
    pooled(mappings, p => linear(p, token, start, end, signal)),
  ]).then(([gh, li]) => {
    if (mappings.length && credentialGeneration !== generation) throw Error("Linear credentials changed. Refresh project activity.");
    const distinct = new Map<string, ProjectActivity["prs"][number]>();
    for (const result of gh) for (const pr of result.rows) {
      const id = pr.url.toLowerCase();
      if (!distinct.has(id) || pr.folders_complete) distinct.set(id, pr);
    }
    return {
      project_key: project.key, start, end, github: gh.map(r => r.source), linear: li.map(r => r.source),
      prs: [...distinct.values()].sort((a, b) => b.merged_at.localeCompare(a.merged_at)),
      issues: [...new Map(li.flatMap(r => r.rows).map(issue => [issue.id, issue])).values()]
        .sort((a, b) => b.completed_at.localeCompare(a.completed_at)),
    };
  });
  if (cache.size >= 32) cache.delete(cache.keys().next().value!);
  if (generation === credentialGeneration) cache.set(key, { at: now, result });
  return result;
}

export function projectActivity(cfg: Bag, boards = new Map<string, Bag>()) {
  return withProjectResolution(async () => {
    const project = projectConfig(cfg);
    const snapshot = await activitySnapshot(project);
    const owners = new Map<string, Set<string>>();
    function claim(key: string, effort: string) {
      const names = owners.get(key) ?? new Set<string>();
      names.add(effort);
      owners.set(key, names);
    }
    for (const path of configFiles()) {
      const member = loadConfig(path);
      try {
        if (projectIdentity(member)?.key !== project.key) continue;
      } catch (e) {
        if (e instanceof AmbiguousProject) continue;
        throw e;
      }
      const state = loadState(member);
      const issues = new Set<string>(member.tickets.map((t: string) => t.toUpperCase()));
      for (const block of Object.values({ ...state.spawned, ...state.archived }) as Bag[]) {
        if (block.name) issues.add(block.name.toUpperCase());
        for (const pr of block.prs ?? []) if (pr.url) claim(pr.url.toLowerCase(), member.name);
      }
      for (const id of issues) claim(id, member.name);
      const board = boards.get(member.name);
      for (const pr of board?.prs ?? []) {
        const block = board?.blocks?.find((b: Bag) => b.id === pr.block);
        const matchesTicket = pr.tickets?.some((t: string) => issues.has(t.toUpperCase()));
        const matchesBlock = block && repoOf(block.cwd)[1]?.toLowerCase() === pr.repo.toLowerCase();
        if (pr.via && (matchesTicket || matchesBlock)) claim(pr.url.toLowerCase(), member.name);
      }
    }
    const names = (id: string) => [...(owners.get(id) ?? [])].sort();
    return { ...snapshot,
      prs: snapshot.prs.map(pr => ({ ...pr, efforts: names(pr.url.toLowerCase()) })),
      issues: snapshot.issues.map(issue => ({ ...issue, efforts: names(issue.identifier.toUpperCase()) })),
    };
  });
}
