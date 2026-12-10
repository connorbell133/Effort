import { execFile } from "node:child_process";
import { posix } from "node:path";
import { promisify } from "node:util";
import type { ActivityPR, ActivitySource } from "../shared/effort.ts";
import type { Bag } from "./core.ts";

const execute = promisify(execFile);
async function github(args: string[], signal: AbortSignal): Promise<Bag | Bag[]> {
  let stdout: string;
  try {
    ({ stdout } = await execute("gh", ["api", "--hostname", "github.com", ...args], { signal, maxBuffer: 12 * 1024 * 1024 }));
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string };
    if (err.code === "ENOENT" || /gh auth login|HTTP 401/i.test(err.stderr ?? "")) throw Error("GitHub CLI authentication is unavailable.");
    throw Error(signal.aborted ? "GitHub request timed out." : "GitHub request failed. Check repository access and API limits.");
  }
  return JSON.parse(stdout);
}

const repositoryQuery = 'query($owner:String!, $name:String!){repository(owner:$owner,name:$name){defaultBranchRef{name} isEmpty}}';
const historyQuery = `query($owner:String!, $name:String!, $branch:String!, $after:String) {
  repository(owner:$owner,name:$name) {
    pullRequests(first:40, after:$after, states:MERGED, baseRefName:$branch, orderBy:{field:UPDATED_AT,direction:DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { number url title author{login} mergedAt updatedAt mergeCommit{oid} changedFiles
        files(first:100){nodes{path changeType} pageInfo{hasNextPage}}
      }
    }
  }
}`;

export async function githubHistory(repo: string, start: string, end: string, signal: AbortSignal, api = github) {
  const source: ActivitySource = { id: repo, name: repo, status: "ok", checked_at: end };
  const prs = new Map<number, ActivityPR>();
  const details = new Set<string>();
  let extraPages = 12;
  const [owner, name] = repo.split("/");
  async function query(document: string, args: string[] = []) {
    signal.throwIfAborted();
    const result = await api(["graphql", "-f", "query=" + document, "-f", "owner=" + owner, "-f", "name=" + name, ...args], signal) as Bag;
    if (result.errors?.length || !result.data?.repository) throw Error("GitHub repository data is unavailable.");
    return result.data.repository;
  }

  try {
    const repository = await query(repositoryQuery);
    source.branch = repository.defaultBranchRef?.name;
    if (!repository.isEmpty && !source.branch) throw Error("GitHub default branch is unavailable.");
    if (source.branch) {
      const seen = new Set<string>();
      let after: string | undefined;
      for (let page = 0; page < 4; page++) {
        const args = ["-f", "branch=" + source.branch];
        if (after) args.push("-f", "after=" + after);
        const list = (await query(historyQuery, args)).pullRequests;
        if (!Array.isArray(list?.nodes) || typeof list.pageInfo?.hasNextPage !== "boolean") throw Error("GitHub returned an incomplete PR page.");
        let pastStart = false;
        for (const row of list.nodes) {
          if (Date.parse(row?.updatedAt) < Date.parse(start)) pastStart = true;
          const merged = Date.parse(row?.mergedAt);
          if (!Number.isFinite(merged) || !Number.isInteger(row.number) || !row.url) throw Error("GitHub returned an incomplete PR.");
          if (merged < Date.parse(start) || merged > Date.parse(end) || prs.has(row.number)) continue;
          const files: Bag[] = row.files?.nodes ?? [];
          const paths = new Set<string>();
          for (const file of files) if (file?.path) paths.add(file.path);
          const complete = row.files?.pageInfo?.hasNextPage === false && paths.size === row.changedFiles &&
            files.every(file => file?.changeType && file.changeType !== "RENAMED");
          const pr: ActivityPR = {
            repo, n: row.number, url: row.url, title: row.title, author: row.author?.login ?? null,
            merged_at: new Date(merged).toISOString(), sha: row.mergeCommit?.oid ?? null,
            folders: [], folders_complete: complete, efforts: [],
          };
          prs.set(pr.n, pr);
          // REST supplies both rename paths and paginates files beyond the embedded list.
          if (!complete) {
            const names = new Set<string>();
            let renamePathsComplete = true;
            try {
              for (let n = 1; extraPages > 0 && n <= 30; n++) {
                signal.throwIfAborted();
                extraPages--;
                const batch = await api([`repos/${repo}/pulls/${pr.n}/files?per_page=100&page=${n}`], signal);
                if (!Array.isArray(batch)) throw Error("Invalid file list");
                for (const f of batch) {
                  if (f.filename) { names.add(f.filename); paths.add(f.filename); }
                  if (f.previous_filename) paths.add(f.previous_filename);
                  if (f.status === "renamed" && !f.previous_filename) renamePathsComplete = false;
                }
                if (batch.length < 100 || names.size >= row.changedFiles) break;
              }
              pr.folders_complete = names.size === row.changedFiles && renamePathsComplete;
            } catch { /* Keep known paths and coverage for the rest of the page. */ }
            if (!pr.folders_complete) details.add("Some PR file lists are incomplete.");
          }
          pr.folders = [...new Set([...paths].map(path => posix.dirname(path)))].sort();
        }
        // A merge precedes or equals the last update, so older updates cannot contain an in-range merge.
        if (pastStart || !list.pageInfo.hasNextPage) break;
        after = list.pageInfo.endCursor;
        if (!after || seen.has(after)) throw Error("GitHub returned an incomplete pagination cursor.");
        seen.add(after);
        if (page === 3) details.add("Reached the 160-PR scan limit.");
      }
    }
  } catch (e) {
    const message = signal.aborted ? "GitHub request timed out." : (e as Error).message;
    source.status = prs.size ? "partial" : /authentication/.test(message) ? "disconnected" : "error";
    details.add(message);
  }
  if (details.size) {
    if (source.status === "ok") source.status = "partial";
    source.detail = [...details].join(" ");
  }
  return { source, rows: [...prs.values()] };
}
