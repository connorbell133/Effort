import { commandTimeout } from "./commandDeadline.ts";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Bag } from "./core.ts";

const execute = promisify(execFile);
const origins = new Map<string, string | null>();
const now = () => Date.now() / 1000;
const options = { encoding: "utf8" as const, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 };

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { ...options, ...commandTimeout(options.timeout), stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
}

export function checkoutOf(cwd?: string): [string | null, string | null] {
  if (!cwd || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return [null, null];
  let dir = realpathSync(cwd);
  for (;;) {
    const dot = join(dir, ".git");
    const stat = statSync(dot, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return [dir, dot];
    if (stat?.isFile()) {
      const gitdir = resolve(
        dir,
        readFileSync(dot, "utf8")
          .trim()
          .replace(/^gitdir:\s*/, ""),
      );
      try {
        return [dir, realpathSync(resolve(gitdir, readFileSync(join(gitdir, "commondir"), "utf8").trim()))];
      } catch {
        return [dir, gitdir];
      }
    }
    if (statSync(join(dir, ".jj"), { throwIfNoEntry: false })?.isDirectory()) return [dir, null];
    const parent = dirname(dir);
    if (parent === dir) return [null, null];
    dir = parent;
  }
}
export function topLevel(cwd?: string) {
  return checkoutOf(cwd)[0];
}
export function jjOnly(cwd?: string): boolean {
  const [top, gitDir] = checkoutOf(cwd);
  return !!top && !gitDir;
}

// jj stores a secondary's repository and a Git backend's location as relative or absolute paths.
function pointedDir(file: string): string | null {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 4096) return null;
    const value = readFileSync(file, "utf8").trim();
    if (!value) return null;
    const path = realpathSync(resolve(dirname(file), value));
    return statSync(path).isDirectory() ? path : null;
  } catch {
    return null;
  }
}
function jjProject(top: string): string {
  const target = pointedDir(join(top, ".jj/repo"));
  return target?.endsWith("/.jj/repo") ? dirname(dirname(target)) : top;
}
function jjGitDir(main: string): string {
  const store = join(main, ".jj/repo/store");
  return pointedDir(join(store, "git_target")) ?? join(store, "git");
}
export function repoOf(cwd?: string, refreshOrigin = false): [string | null, string | null] {
  const [top, common] = checkoutOf(cwd);
  if (!top) return [null, null];
  const primary = jjProject(top);
  if (primary !== top) return repoOf(primary, refreshOrigin);
  // A colocated secondary can use the bare Git store inside a non-colocated primary.
  const main = common?.endsWith("/.jj/repo/store/git") ? resolve(common, "../../../..")
    : common ? (common.endsWith("/.git") ? dirname(common) : common) : top;
  const gitDir = common ?? jjGitDir(main);
  if (refreshOrigin || !origins.has(gitDir)) {
    let repo = null;
    try {
      repo = git(main, "--git-dir=" + gitDir, "remote", "get-url", "origin").match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/)?.[1] ?? null;
    } catch {
      /* no GitHub origin */
    }
    if (origins.size >= 256) origins.clear();
    origins.set(gitDir, repo);
  }
  return [main, origins.get(gitDir) ?? null];
}
export function worktrees(main: string): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  const store = jjOnly(main) ? jjGitDir(jjProject(main)) : null;
  if (store && !statSync(store, { throwIfNoEntry: false })?.isDirectory()) return result;
  let path = "";
  try {
    for (const line of git(main, ...(store ? ["--git-dir=" + store] : []), "worktree", "list", "--porcelain", "-z").split("\0")) {
      if (line.startsWith("worktree ")) path = line.slice(9);
      if (line.startsWith("branch refs/heads/")) result[line.slice(18)] = path;
    }
  } catch {
    /* checkout may have disappeared */
  }
  return result;
}
export function branch(cwd: string) {
  try {
    return cwd && !jjOnly(cwd) ? git(cwd, "branch", "--show-current") : "";
  } catch {
    return "";
  }
}
export function ticketIds(pattern: string, text: string): string[] {
  return (text.match(new RegExp(pattern, "g")) ?? []).filter((t) => !/^BURST-\d+$/i.test(t));
}

const LIST =
  "query($q:String!,$endCursor:String){search(query:$q,type:ISSUE,first:100,after:$endCursor){\npageInfo{hasNextPage endCursor}nodes{... on PullRequest{\nnumber title url state isDraft isCrossRepository closedAt updatedAt headRefName headRefOid repository{nameWithOwner}}}}}";
const OPEN =
  "query($q:String!,$endCursor:String){search(query:$q,type:ISSUE,first:100,after:$endCursor){\npageInfo{hasNextPage endCursor}nodes{... on PullRequest{\nid url title isDraft headRefName headRefOid updatedAt reviewDecision commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}";
const DETAILS =
  "query($b:[ID!]!,$c:[ID!]!){b:nodes(ids:$b){... on PullRequest{url body}}\nc:nodes(ids:$c){... on PullRequest{url comments(last:10){nodes{body url}}}}}";

function pythonJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(pythonJson).join(", ") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => pythonJson(k) + ": " + pythonJson(v))
        .join(", ") +
      "}"
    );
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
async function gh(...args: string[]) {
  return (await execute("gh", args, options)).stdout;
}
async function gql(query: string, args: Bag, cache?: Bag): Promise<Bag[]> {
  const key = pythonJson([query, args]);
  const path =
    cache && cache.ttl > 0
      ? join(cache.dir, createHash("sha1").update(key).digest("hex").slice(0, 16) + ".json")
      : null;
  let saved: Bag | undefined;
  if (path) {
    try {
      const v = JSON.parse(readFileSync(path, "utf8"));
      if (Number.isFinite(v.at) && Array.isArray(v.data) && v.q === key) saved = v;
    } catch {
      /* cache miss */
    }
  }
  const stamp = (at: number) => {
    if (cache) cache.at = Math.min(cache.at ?? at, at);
  };
  if (saved && cache && now() - saved.at < cache.ttl) {
    stamp(saved.at);
    return saved.data;
  }
  const paged = query.includes("$endCursor");
  const argv = ["api", "graphql", "-f", "query=" + query, ...(paged ? ["--paginate", "--slurp"] : [])];
  for (const [k, v] of Object.entries(args)) {
    if (Array.isArray(v)) {
      if (!v.length) argv.push("-f", k + "[]");
      for (const x of v) argv.push("-f", k + "[]=" + x);
    } else argv.push("-f", k + "=" + v);
  }
  let data: Bag[];
  try {
    const raw = JSON.parse(await gh(...argv));
    data = paged ? raw : [raw];
    if (!Array.isArray(data) || data.some((p) => !p.data || p.errors?.length))
      throw Error("GitHub returned an incomplete response");
  } catch (e) {
    if (!saved || !cache) throw e;
    cache.stale = `PRs from ${Math.floor((now() - saved.at) / 60)}m ago: ${String(e).slice(0, 120)}`;
    stamp(saved.at);
    return saved.data;
  }
  const at = now();
  stamp(at);
  if (path) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = path + "." + process.pid + "." + crypto.randomUUID();
    writeFileSync(tmp, JSON.stringify({ at, q: key, data }), { mode: 0o600 });
    renameSync(tmp, path);
  }
  return data;
}
async function search(query: string, q: string, cache?: Bag): Promise<Bag[]> {
  return (await gql(query, { q }, cache)).flatMap((page) => page.data.search.nodes.filter(Boolean));
}

export async function fetchPrs(
  repos: Set<string>,
  ticketRE: string,
  sinceDays: number,
  proofMarker?: string | null,
  branches = new Set<string>(),
  cache?: Bag,
  tix = new Set<string>(),
  memo?: Bag,
): Promise<Bag[]> {
  if (!repos.size) return [];
  const date = new Date();
  date.setDate(date.getDate() - sinceDays);
  const since = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
  const q =
    [...repos]
      .sort()
      .map((r) => "repo:" + r)
      .join(" ") +
    " is:pr author:@me updated:>=" +
    since;
  const named = (n: Bag, body = "") => {
    const found = ticketIds(ticketRE, n.title + " " + n.headRefName.toUpperCase());
    return found.length ? found : ticketIds(ticketRE, body || "").slice(0, 1);
  };
  const owned = (n: Bag, body = "") =>
    branches.has(n.headRefName) || named(n, body).some((t) => tix.has(t.toUpperCase()));
  async function details(b: string[], c: string[]): Promise<Bag> {
    if (!proofMarker) c = [];
    return b.length || c.length ? (await gql(DETAILS, { b: b.sort(), c: c.sort() }, cache))[0].data : { b: [], c: [] };
  }
  async function observedSearch(query: string, filter: string) {
    const own: Bag = { dir: cache?.dir, ttl: cache?.ttl ?? 0 };
    const nodes = await search(query, filter, own);
    if (cache) {
      if (own.at) cache.at = Math.min(cache.at ?? own.at, own.at);
      if (own.stale) cache.stale = own.stale;
    }
    return { nodes, observedAt: own.at as number | undefined };
  }
  async function openDetails() {
    const { nodes: opened, observedAt } = await observedSearch(OPEN, q + " is:open");
    const undecided = opened.filter((n) => !named(n).length && !branches.has(n.headRefName));
    const d = await details(
      undecided.map((n) => n.id),
      opened.filter((n) => owned(n)).map((n) => n.id),
    );
    const bodies = new Map<string, string>(d.b.filter(Boolean).map((n: Bag) => [n.url, n.body]));
    const late = await details(
      [],
      undecided.filter((n) => owned(n, bodies.get(n.url))).map((n) => n.id),
    );
    return {
      opened: new Map(opened.map((n) => [n.url, n])),
      observedAt,
      bodies,
      comments: new Map<string, Bag[]>([...d.c, ...late.c].filter(Boolean).map((n) => [n.url, n.comments.nodes])),
    };
  }
  let kept = memo?.q === q && now() - (memo?.at || 0) < (memo?.full ?? 600);
  let [list, { opened, observedAt: openObservedAt, bodies, comments }] = await Promise.all([
    kept ? Promise.resolve({ nodes: memo!.nodes as Bag[], observedAt: memo!.observedAt as number | undefined }) : observedSearch(LIST, q),
    openDetails(),
  ]);
  const openedList = list.nodes.filter((n) => n.state === "OPEN");
  if (kept && (openedList.length !== opened.size || openedList.some((n) => !opened.has(n.url)))) {
    list = await observedSearch(LIST, q);
    kept = false;
  }
  if (memo && !kept) Object.assign(memo, { q, ...list, at: now() });
  const result: Bag[] = [];
  for (const n of list.nodes) {
    const found = named(n, bodies.get(n.url));
    if (!found.length && !branches.has(n.headRefName)) continue;
    const o = opened.get(n.url);
    const rec = proofOf(comments.get(n.url) ?? [], proofMarker);
    result.push({
      repo: n.repository.nameWithOwner,
      n: n.number,
      url: n.url,
      title: n.title,
      state: n.state,
      observedAt: (o ? openObservedAt : list.observedAt) ?? null,
      crossRepository: n.isCrossRepository,
      draft: o?.isDraft ?? n.isDraft,
      closed: n.closedAt ?? null,
      branch: n.headRefName,
      head: o?.headRefOid ?? n.headRefOid,
      updated: o?.updatedAt ?? n.updatedAt,
      review: o?.reviewDecision || "",
      ci: o?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state || "",
      tickets: [...new Set(found.map((t) => t.toUpperCase()))].sort(),
      rec,
    });
  }
  return result;
}

/** The newest proof comment: its first line names a full commit SHA and its body holds the proof marker. */
export function proofOf(comments: Bag[], proofMarker?: string | null): { sha: string; url: string } | null {
  let rec: null | { sha: string; url: string } = null;
  for (const c of comments) {
    const sha = c.body
      .trim()
      .split("\n")[0]
      .match(/\b[0-9a-f]{40}\b/)?.[0];
    if (sha && proofMarker && c.body.includes(proofMarker)) rec = { sha, url: c.url };
  }
  return rec;
}
export async function changedSince(pr: Bag, sha: string, cache: Bag): Promise<string[]> {
  if (pr.head === sha) return [];
  const key = `${pr.repo}:${sha}..${pr.head}`;
  if (cache[key]) return cache[key];
  try {
    const [files, mine] = await Promise.all([
      gh("api", `repos/${pr.repo}/compare/${sha}...${pr.head}`, "--jq", "[.files[].filename]"),
      gh("api", "--paginate", `repos/${pr.repo}/pulls/${pr.n}/files`, "--jq", ".[].filename"),
    ]);
    const owned = new Set(mine.trimEnd().split("\n"));
    return (cache[key] = JSON.parse(files).filter(
      (f: string) =>
        owned.has(f) &&
        !/(\.test\.|\.spec\.|\/tests?\/|\/e2e\/|__tests__|\.snap$|_test\.py$|\/test_[^/]+\.py$)/.test(f),
    ));
  } catch {
    return ["?compare failed"];
  }
}
export async function checks(pr: Bag): Promise<Bag[]> {
  try {
    return JSON.parse(await gh("pr", "checks", String(pr.n), "-R", pr.repo, "--json", "name,bucket"));
  } catch (e) {
    return [{ name: "gh failed: " + String(e).slice(0, 60), bucket: "fail" }];
  }
}
