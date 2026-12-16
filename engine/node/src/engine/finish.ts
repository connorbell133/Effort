// Finishing a burst through rex-effort: `pr`, `checks`, `done` without an argument, and `proof post`.
// Each reads the burst's own record (its checkout, branch, base, report and checks) so an agent never
// needs raw git or gh to finish, and each judges with the engine's own `unmet`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { effortState } from "../adapters/effortPaths.ts";
import type { CheckRow, FinishFailure, PrChecksParams, PrChecksResult, PrStatusResult, PrOpenParams, PrOpenResult, ProofPostParams, ProofPostResult, PullRequestIdentity } from "../shared/finishOperations.ts";
import { acquireLock, updateState, type Bag } from "./core.ts";
import { changedNothing } from "./checkoutStart.ts";
import { branch, changedSince, jjOnly, proofOf, repoOf, ticketIds, topLevel } from "./gitinfo.ts";
import { fill, loadBurst } from "./burst.ts";
import { recorderConf } from "./recorder.ts";
import { finishChecks, noRemote, PR_CHECKS, runCheck, unmet } from "./model.ts";
import { callerBurst } from "./localCommands.ts";
import { commandTimeout } from "./commandDeadline.ts";
import { captureCurrentWork, checkoutEvidence, matchesVerifiedHead, rememberPrReceipt, rememberWorkCheck, type CheckObservation } from "./workOutcomeEvidence.ts";

const options = { encoding: "utf8" as const, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 };
function run(cmd: string, args: string[], input?: string, keep = false, timeout = options.timeout): string {
  try {
    return execFileSync(cmd, args, { ...options, ...commandTimeout(timeout), input, stdio: ["pipe", "pipe", "pipe"] }).trimEnd();
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message: string; code?: string };
    if (keep && err.stdout) return err.stdout.trimEnd();
    if (err.code === "ETIMEDOUT") throw Object.assign(Error(`${cmd} ${args.slice(0, 2).join(" ")}: timed out`), { timedOut: true });
    // What failed is at the end (a pre-push hook prints its test run first, on either stream): the last 500 characters are said.
    const said = [err.stdout, err.stderr].filter(Boolean).join("\n").trim() || err.message;
    throw Object.assign(Error(`${cmd} ${args.slice(0, 2).join(" ")}: ${said.slice(-500)}`), { said });
  }
}
const gh = (...args: string[]) => run("gh", args);
const git = (cwd: string, ...args: string[]) => run("git", ["-C", cwd, ...args]);

class FinishIssue extends Error {
  readonly status: FinishFailure["status"];
  readonly pr?: PullRequestIdentity;

  constructor(status: FinishFailure["status"], message: string, pr?: PullRequestIdentity) {
    super(message);
    this.status = status;
    this.pr = pr;
  }
}

export function finishFailure(error: unknown): FinishFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (!(error instanceof FinishIssue)) return { status: "unavailable", message };
  return { status: error.status, message, ...(error.pr ? { pr: error.pr } : {}) };
}

function refuse(message: string): never {
  throw new FinishIssue("refused", message);
}

function requireBurst(cfg: Bag, texts: Bag, block: string): { id: string; rec: Bag } {
  if (!block) refuse(texts.no_block);
  if (!cfg._path) refuse(fill(texts.not_configured, { session: cfg.session }));
  const { id, rec } = callerBurst(cfg, texts, block);
  if (!rec?.dir) refuse(texts.not_burst);
  return { id, rec };
}

const PR_FIELDS =
  "number url title state createdAt closedAt isDraft isCrossRepository headRefName headRefOid baseRefName commits(last:1){nodes{commit{statusCheckRollup{state}}}} comments(last:10){nodes{body url}}";
const BY_BRANCH = `query($owner:String!,$name:String!,$head:String!){repository(owner:$owner,name:$name){pullRequests(headRefName:$head,first:10,orderBy:{field:CREATED_AT,direction:DESC}){nodes{${PR_FIELDS}}}}}`;
const HAS_BRANCH = "query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){name}}}";
const BY_NUMBER = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){${PR_FIELDS}}}}`;

function githubRepository(output: string): Bag | null {
  try {
    const response = JSON.parse(output);
    const repository = response?.data?.repository;
    if (!response?.errors?.length && repository && typeof repository === "object" && !Array.isArray(repository)) return repository;
  } catch {
    /* Invalid JSON provides no evidence about the repository. */
  }
  return null;
}

// comments(last:10), as fetchPrs reads them: proof the engine does not see is not proof here either.
/** A PR as the engine sees it: `n`, `state`, `ci` (its head's check rollup), `head`, `rec` (the proof comment). */
function findPr(repo: string, by: { branch?: string; n?: number; since?: string }, texts: Bag, marker?: string | null): Bag | null {
  const [owner, name] = repo.split("/");
  const args = ["api", "graphql", "-f", "query=" + (by.n ? BY_NUMBER : BY_BRANCH), "-f", "owner=" + owner, "-f", "name=" + name];
  if (by.n) args.push("-F", "n=" + by.n);
  else args.push("-f", "head=" + by.branch);
  const data = githubRepository(gh(...args));
  if (!data || (by.n ? !Object.hasOwn(data, "pullRequest") : !Array.isArray(data.pullRequests?.nodes)))
    throw Error(fill(texts.pr_lookup_unavailable, { repo, branch: by.branch ?? "", n: by.n ?? "" }));
  // A closed or merged PR from before the burst started is an earlier burst's, on the same branch name.
  const since = Date.parse(by.since || "") || 0;
  const nodes: Bag[] = by.n
    ? [data?.pullRequest].filter(Boolean)
    : data.pullRequests.nodes.filter((p: Bag) => p.headRefName === by.branch && !p.isCrossRepository
      && (p.state === "OPEN" || !(Date.parse(p.createdAt) < since)));
  const p = nodes.find((p) => p.state === "OPEN") ?? nodes[0];
  if (!p) return null;
  return {
    repo,
    n: p.number,
    url: p.url,
    title: p.title,
    state: p.state,
    closed: p.closedAt ?? null,
    crossRepository: p.isCrossRepository,
    draft: p.isDraft,
    branch: p.headRefName,
    base: p.baseRefName,
    head: p.headRefOid,
    ci: p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state || "",
    rec: proofOf(p.comments?.nodes ?? [], marker),
    comments: p.comments?.nodes ?? [],
  };
}

function githubRepo(dir: string, texts: Bag): string {
  const repo = repoOf(dir, true)[1];
  if (!repo) refuse(fill(texts.no_github, { dir }));
  return repo;
}
const proofMarker = (cfg: Bag): string => (recorderConf(cfg) || cfg).proof_marker;

// A burst with no branch of its own (a detached or jj checkout) has its PR found only by ticket, as the
// engine finds it: these commands leave its PR checks to the engine. One in a checkout with no GitHub origin
// has no PR checks at all (finishChecks): it finishes on its commits and report.
const ownChecks = (rec: Bag): string[] => finishChecks(rec).filter((c: string) => rec.branch || !PR_CHECKS.includes(c));
const contractHasPr = (rec: Bag): boolean => ownChecks({ ...rec, nothing_to_publish: false }).some((c: string) => PR_CHECKS.includes(c));

/** What the engine will judge left for this burst, as `[check, text]`: its finish checks, against its PR. */
export async function judge(cfg: Bag, conf: Bag, name: string, rec: Bag, pr: Bag | null): Promise<[string, string][]> {
  if (pr?.rec) pr.proof_ok = !(await changedSince(pr, pr.rec.sha, {})).length;
  const left = unmet({ name, spawn: rec, prs: pr ? [pr] : [] }, conf.check_commands, conf.texts, ownChecks(rec));
  if (rec.report && !existsSync(rec.report) && !left.some(([c]) => c === "report"))
    left.unshift(["report", fill(conf.texts.left.report, { report: rec.report, name })]);
  return left;
}

function burstPr(cfg: Bag, rec: Bag, texts: Bag): Bag | null {
  if (!rec.branch) return null;
  const [top, repo] = repoOf(rec.dir, true);
  if (!repo) {
    if (top) return null;
    refuse(fill(texts.no_github, { dir: rec.dir }));
  }
  return findPr(repo, { branch: rec.branch, since: rec.at }, texts, proofMarker(cfg));
}

// Right after a push GitHub may not have registered any checks yet: an empty rollup is waited on for
// up to four polls (a minute), so a repository with no CI is not waited on forever.
async function ciStarted(
  cfg: Bag, rec: Bag, texts: Bag, poll: number, pending: boolean, onWait: ((text: string) => void) | undefined, signal?: AbortSignal,
): Promise<Bag | null> {
  let pr = burstPr(cfg, rec, texts),
    starting = 4;
  while (pr?.state === "OPEN" && ((pending && PENDING.has(pr.ci)) || (!pr.ci && starting-- > 0))) {
    onWait?.(fill(texts.checks_waiting, { n: pr.n, ci: pr.ci.toLowerCase() || "not started" }));
    await delay(poll, undefined, { signal });
    pr = burstPr(cfg, rec, texts);
  }
  return pr;
}
const PENDING = new Set(["PENDING", "EXPECTED"]);

const identity = (pr: Bag): PullRequestIdentity => ({ n: pr.n, url: pr.url });

function tryReadPr(read: () => Bag | null): Bag | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** Scoped workers and the daemon serialize writes to the same repository branch. */
export async function openOwnedPr(cfg: Bag, params: PrOpenParams, conf: Bag, signal?: AbortSignal): Promise<PrOpenResult> {
  const texts = conf.texts.finish_commands;
  try {
    const { rec } = requireBurst(cfg, texts, params.block ?? "");
    const [top, repo] = repoOf(rec.dir, true);
    const key = createHash("sha256").update(JSON.stringify([repo?.toLowerCase() || top || rec.dir, rec.branch])).digest("hex");
    const release = await acquireLock(join(effortState(), ".delivery-locks", "pr-" + key + ".lock"), false, signal);
    try {
      signal?.throwIfAborted();
      return openBurstPr(cfg, params, conf);
    } finally {
      release?.();
    }
  } catch (error) {
    return finishFailure(error);
  }
}

/** Push the burst's branch and open or update its PR. The branch is read again after the push, before any GitHub write. */
export function openBurstPr(cfg: Bag, a: Omit<PrOpenParams, "effort">, conf: Bag, pushTimeout = 15 * 60_000): PrOpenResult {
  const texts = conf.texts.finish_commands;
  try {
    const { id, rec } = requireBurst(cfg, texts, a.block ?? "");
    const work = captureCurrentWork(cfg, id);
    const vars = { name: rec.name, branch: rec.branch || "", current: "", base: rec.base || "" };
    if (rec.shared) refuse(fill(texts.pr_helper, vars));
    const current = branch(rec.dir);
    vars.current = current || "(detached)";
    if (!rec.branch || current !== rec.branch || ["main", "master", rec.base].includes(rec.branch))
      refuse(fill(texts.pr_branch, vars));

    const [top, repo] = repoOf(rec.dir, true);
    if (!repo) {
      if (top) refuse(fill(texts.pr_no_remote, { dir: rec.dir, report: rec.report || "", name: rec.name }));
      refuse(fill(texts.no_github, { dir: rec.dir }));
    }
    const read = () => findPr(repo, { branch: rec.branch, since: rec.at }, texts);
    const checkMerged = (pr: Bag | null) => {
      if (pr?.state === "MERGED") throw new FinishIssue("refused", fill(texts.pr_merged, { n: pr.n, url: pr.url }), identity(pr));
    };
    // A merged PR's deleted branch must not be recreated with commits no PR holds.
    const beforePush = read();
    checkMerged(beforePush);
    const label = ticketIds(cfg.ticket, rec.name.toUpperCase())[0] || rec.name;
    const has = (t: string) => t.toUpperCase().includes(label.toUpperCase());
    const line = String(rec.task || "").trim().split("\n")[0].trim();
    const task = line.length > 80 ? line.slice(0, 79).trimEnd() + "…" : line;
    const title = a.title ? (has(a.title) ? a.title : label + ": " + a.title) : task ? label + ": " + task : label;
    // GitHub accepts a branch as a base. A commit, tag or local branch leaves the repository default.
    const base = String(rec.base || "").replace(/^origin\//, "");
    let named = "";
    if (base) {
      const onGithub = githubRepository(gh("api", "graphql", "-f", "query=" + HAS_BRANCH, "-f", "owner=" + repo.split("/")[0], "-f", "name=" + repo.split("/")[1], "-f", "ref=refs/heads/" + base));
      if (!onGithub || !Object.hasOwn(onGithub, "ref")) throw Error(fill(texts.pr_base_unavailable, { repo, base }));
      if (onGithub.ref) named = base;
    }
    const pushedHead = work && checkoutEvidence(rec.dir);
    try {
      run("git", ["-C", rec.dir, "push", "-u", ...(a.force ? ["--force-with-lease"] : []), "origin", rec.branch], undefined, false, pushTimeout);
    } catch (error) {
      const err = error as Error & { timedOut?: boolean; said?: string };
      if (/non-fast-forward|fetch first|stale info/.test(err.said ?? err.message)) refuse(fill(texts.push_rejected, vars));
      const pr = tryReadPr(read);
      const message = err.timedOut ? fill(texts.push_timeout, { minutes: Math.round(pushTimeout / 60_000) }) : err.message;
      // A remote can accept a push before the process returns. Leave the PR untouched until the next explicit attempt.
      throw new FinishIssue("uncertain", message, pr ? identity(pr) : undefined);
    }

    let pr: Bag | null;
    let uncommitted: number;
    const afterPush = (error: unknown, known: Bag | null): FinishFailure => ({
      status: "uncertain",
      message: fill(texts.push_confirmed, { branch: rec.branch, error: finishFailure(error).message }),
      push: { branch: rec.branch, status: "confirmed" },
      ...(known ? { pr: identity(known) } : {}),
    });
    try {
      pr = read();
    } catch (error) {
      return afterPush(error, beforePush);
    }
    checkMerged(pr);
    try {
      uncommitted = git(rec.dir, "status", "--porcelain").split("\n").filter(Boolean).length;
    } catch (error) {
      return afterPush(error, pr);
    }
    if (pr?.state === "OPEN") {
      if (a.title && pr.title !== title) {
        try {
          gh("pr", "edit", String(pr.n), "-R", repo, "--title", title);
        } catch (error) {
          const updated = tryReadPr(() => findPr(repo, { n: pr.n }, texts));
          if (updated?.title !== title) return afterPush(error, updated ?? pr);
        }
      }
      if (pushedHead && matchesVerifiedHead(work, pushedHead, pr))
        rememberPrReceipt(cfg, work, pr, beforePush?.head && beforePush.head !== pr.head ? "updated" : "associated");
      return { status: "updated", branch: rec.branch, pr: identity(pr), uncommitted };
    }
    const body = a.body ?? fill(texts.pr_body, { name: rec.name, base: named || "the default branch", task: rec.task || "" });
    try {
      const url = gh(
        "pr", "create", "-R", repo, "--head", rec.branch, "--title", title, "--body", body,
        ...(named ? ["--base", named] : []),
        ...(a.draft ? ["--draft"] : []),
      ).split("\n").at(-1) ?? "";
      const number = url.match(/\/pull\/(\d+)$/)?.[1];
      if (!number) throw Error(fill(texts.pr_create_unconfirmed, { repo, branch: rec.branch }));
      rememberPrReceipt(cfg, work, { repo, n: Number(number), branch: rec.branch, head: pushedHead?.head ?? undefined, state: "OPEN" }, "created");
      return { status: "created", branch: rec.branch, pr: { n: Number(number), url }, uncommitted };
    } catch (error) {
      // A lost acknowledgment or a concurrent creation can leave the PR visible even though gh failed.
      const existing = tryReadPr(read);
      checkMerged(existing);
      if (existing?.state === "OPEN") {
        if (pushedHead && matchesVerifiedHead(work, pushedHead, existing)) rememberPrReceipt(cfg, work, existing, "associated");
        return { status: "reconciled", branch: rec.branch, pr: identity(existing), uncommitted };
      }
      return afterPush(error, existing);
    }
  } catch (error) {
    return finishFailure(error);
  }
}

export function formatPrOpen(result: PrOpenResult, texts: Bag): string {
  if (!("branch" in result)) throw Error(result.message);
  const after = result.uncommitted ? "\n" + fill(texts.pr_uncommitted, { n: result.uncommitted }) : "";
  return fill(result.status === "created" ? texts.pr_opened : texts.pr_updated, { branch: result.branch, ...result.pr }) + after;
}

export function openPr(cfg: Bag, a: Omit<PrOpenParams, "effort">, conf = loadBurst(cfg), pushTimeout?: number): string {
  return formatPrOpen(openBurstPr(cfg, { block: process.env.REX_BLOCK, ...a }, conf, pushTimeout), conf.texts.finish_commands);
}

/** The PR's GitHub checks: name, bucket, link, and the tail of a failing job's log. */
export function prChecks(pr: Bag, tail = 25): CheckRow[] {
  // gh exits 8 while a check is pending and 1 when one fails, still printing them all; a PR with no
  // checks at all exits 1 with nothing on stdout ("no checks reported").
  let rows: CheckRow[] = [];
  try {
    rows = JSON.parse(run("gh", ["pr", "checks", String(pr.n), "-R", pr.repo, "--json", "name,bucket,link,workflow"], undefined, true) || "[]");
  } catch (e) {
    if (!/no checks reported/i.test(String((e as Error).message)))
      rows = [{ name: "gh pr checks failed: " + String((e as Error).message).slice(0, 200), bucket: "fail" }];
  }
  for (const r of rows) {
    const job = r.bucket === "fail" ? String(r.link || "").match(/\/job\/(\d+)/)?.[1] : null;
    if (!job) continue;
    try {
      r.log = gh("run", "view", "--job", job, "-R", pr.repo, "--log-failed").split("\n").slice(-tail).join("\n");
    } catch (e) {
      r.log = String((e as Error).message).slice(0, 200);
    }
  }
  return rows;
}

export function observeBurstPr(cfg: Bag, params: PrChecksParams, conf: Bag): PrStatusResult {
  try {
    const texts = conf.texts.finish_commands;
    const { rec } = requireBurst(cfg, texts, params.block ?? "");
    const pr = burstPr(cfg, rec, texts);
    return { status: "observed", pr: pr && { n: pr.n, state: pr.state, ci: pr.ci },
      ...(pr && { message: fill(texts.checks_waiting, { n: pr.n, ci: pr.ci.toLowerCase() || "not started" }) }) };
  } catch (error) {
    return finishFailure(error);
  }
}

/** The burst's checks and what the engine judges left. */
export async function checkBurstPr(
  cfg: Bag, a: Omit<PrChecksParams, "effort">, conf: Bag, options: { poll?: number; onWait?: (text: string) => void; signal?: AbortSignal } = {},
): Promise<PrChecksResult> {
  try {
    const texts = conf.texts.finish_commands;
    const { id, rec } = requireBurst(cfg, texts, a.block ?? "");
    const work = captureCurrentWork(cfg, id);
    const pr = a.wait ? await ciStarted(cfg, rec, texts, options.poll ?? 15_000, true, options.onWait, options.signal) : burstPr(cfg, rec, texts);
    const observedAt = new Date().toISOString();
    const checks = pr?.state === "OPEN" ? prChecks(pr) : [];
    const left = await judge(cfg, conf, rec.name, rec, pr);
    // The effort's own merge gates that are commands, run as the engine runs them.
    const gates = (cfg.merge_ready || [])
      .filter((c: string) => Object.hasOwn(conf.check_commands || {}, c))
      .map((c: string) => {
        const [ok, output] = pr ? runCheck(conf.check_commands[c], rec.dir, { REX_EFFORT_PR: String(pr.n), REX_EFFORT_DIR: rec.dir }) : [false, "no PR"];
        return { name: c, ok, output };
      });
    if (work) rememberWorkCheck(cfg, work, {
      checkout: checkoutEvidence(rec.dir), report: rec.report, commands: conf.check_commands || {}, left, pr,
      at: observedAt, exactLookup: !!rec.branch && !noRemote(rec.dir),
    });
    return {
      status: "checked",
      availability: pr ? "pr" : noRemote(rec.dir) ? "local_only" : rec.branch ? "missing" : "no_branch",
      name: rec.name,
      dir: rec.dir,
      pr: pr && { ...identity(pr), state: pr.state, draft: pr.draft, ci: pr.ci, head: pr.head, proof: pr.rec, proof_ok: !!pr.proof_ok },
      checks,
      finish: ownChecks(rec).map((c: string) => ({ name: c, ok: !left.some(([k]) => k === c), left: left.find(([k]) => k === c)?.[1] ?? null })),
      merge_gates: gates,
      left: left.map(([, text]) => text),
    };
  } catch (error) {
    return finishFailure(error);
  }
}

export function formatPrChecks(result: PrChecksResult, json: boolean, texts: Bag): { text: string; left: number } {
  if (result.status !== "checked") throw Error(result.message);
  const { pr, checks, finish, merge_gates, left, availability, name, dir } = result;
  if (json) {
    const legacyPr = pr && { n: pr.n, url: pr.url, state: pr.state, ci: pr.ci, head: pr.head, proof: pr.proof, proof_ok: pr.proof_ok };
    return { text: JSON.stringify({ pr: legacyPr, checks, finish, merge_gates, left }), left: left.length };
  }
  const out: string[] = [
    pr ? `#${pr.n} ${pr.state.toLowerCase()}${pr.draft ? " draft" : ""}, checks ${pr.ci.toLowerCase() || "none"}: ${pr.url}`
    : availability === "local_only" ? fill(texts.no_remote, { name, dir })
    : availability === "missing" ? texts.no_pr : fill(texts.no_branch, { name }),
  ];
  for (const r of checks) {
    out.push(`  ${r.bucket.padEnd(8)} ${r.workflow ? r.workflow + " / " : ""}${r.name}${r.link ? "  " + r.link : ""}`);
    if (r.log) out.push(...r.log.split("\n").map((line) => "      " + line));
  }
  for (const f of finish) out.push(`${f.ok ? "✓" : "✗"} ${f.name}${f.left ? ": " + f.left : ""}`);
  for (const g of merge_gates) out.push(`${g.ok ? "✓" : "✗"} ${g.name} (merge gate)${g.output ? ": " + g.output : ""}`);
  out.push(left.length ? fill(texts.left_summary, { left: left.join("; ") }) : texts.nothing_left);
  return { text: out.join("\n"), left: left.length };
}

export async function checksReport(
  cfg: Bag, a: Omit<PrChecksParams, "effort"> & { json?: boolean }, conf = loadBurst(cfg), poll?: number,
): Promise<{ text: string; left: number }> {
  const result = await checkBurstPr(cfg, { block: process.env.REX_BLOCK, wait: a.wait }, conf, { poll, onWait: console.error });
  return formatPrChecks(result, !!a.json, conf.texts.finish_commands);
}

/** `rex-effort done` with no argument: the burst's report path to record, once nothing is left ("" for a block no burst briefed). */
export async function doneDefault(cfg: Bag, conf = loadBurst(cfg), poll = 15_000, block = process.env.REX_BLOCK,
  observed?: (observation: CheckObservation) => void): Promise<string> {
  const texts = conf.texts.finish_commands;
  const { id, rec } = callerBurst(cfg, texts, block);
  if (!rec?.report) return "";
  // A burst asked to look, not to change, has nothing a PR could hold. Decided again on each `done`, so a burst that
  // commits later needs its PR again.
  const unchanged = contractHasPr(rec) && changedNothing(rec);
  if (unchanged !== !!rec.nothing_to_publish) {
    updateState(cfg, (st) => {
      if (!st.spawned[id]) return;
      if (unchanged) st.spawned[id].nothing_to_publish = true;
      else delete st.spawned[id].nothing_to_publish;
    });
    if (unchanged) rec.nothing_to_publish = true;
    else delete rec.nothing_to_publish;
  }
  // Only a check other than the report needs the PR: a report-only burst, or one in a checkout with no
  // GitHub origin (its PR checks are dropped and burstPr asks nothing), records without asking GitHub.
  const checks = ownChecks(rec);
  const needsPr = checks.some((c: string) => c !== "report") && rec.dir;
  // `green` passes on an empty rollup (a repository with no CI), so CI that has not registered yet is given its minute first.
  const pr = !needsPr ? null : checks.includes("green") ? await ciStarted(cfg, rec, texts, poll, false, console.error) : burstPr(cfg, rec, texts);
  const left = await judge(cfg, conf, rec.name, rec, pr);
  if (left.length) throw Error(fill(texts.done_left, { name: rec.name, left: left.map(([, t]) => t).join("; ") }));
  if (observed) observed({
    checkout: checkoutEvidence(rec.dir), report: rec.report, commands: conf.check_commands || {},
    left, pr, at: new Date().toISOString(),
  });
  return rec.report;
}

/** The proof comment in the format the proof check reads: the head commit on its first line, the marker in its body. */
export function proofComment(head: string, proof: string): string {
  return `Proof of ${head}\n\n${proof.trim()}\n`;
}

/** Post proof of the PR's exact head from the supplied caller's checkout. */
export async function postBurstProof(
  cfg: Bag, a: Omit<ProofPostParams, "effort">, conf: Bag, signal?: AbortSignal,
): Promise<ProofPostResult> {
  const texts = conf.texts.finish_commands;
  try {
    const dir = topLevel(a.cwd) || (a.block && cfg._path ? callerBurst(cfg, texts, a.block).rec?.dir : null);
    if (!dir) refuse(texts.not_burst);
    const marker = proofMarker(cfg);
    const repo = githubRepo(dir, texts);
    const number = a.pr || findPr(repo, { branch: branch(dir) }, texts)?.n;
    if (!number) refuse(texts.no_pr);
    // Use the same kernel lock in daemon and standalone callers, including callers in other efforts.
    // The last reader must see a concurrent caller's comment before deciding to write it again.
    const key = createHash("sha256").update(repo.toLowerCase() + "#" + number).digest("hex");
    const release = await acquireLock(join(effortState(), ".delivery-locks", key + ".lock"), false, signal);
    try {
      const pr = findPr(repo, { n: number }, texts, marker);
      if (!pr) refuse(texts.no_pr);
      if (pr.state !== "OPEN") refuse(fill(texts.proof_closed, { n: pr.n, state: pr.state.toLowerCase() }));
      // A recorder's checkout may be detached. It still must be at the PR head.
      const local = jjOnly(dir) ? "@" : git(dir, "rev-parse", "HEAD");
      if (local !== pr.head) refuse(fill(texts.proof_unpushed, { n: pr.n, local: local.slice(0, 7), head: pr.head.slice(0, 7) }));
      let proof = String(a.target ?? "");
      if (!/^https?:\/\//.test(proof)) {
        const file = resolve(a.cwd, proof);
        if (!proof || !statSync(file, { throwIfNoEntry: false })?.isFile()) refuse(fill(texts.proof_target, { target: proof }));
        const bytes = readFileSync(file);
        if (bytes.includes(0)) refuse(fill(texts.proof_binary, { file: proof, marker }));
        proof = bytes.toString("utf8");
      }
      if (marker && !proof.includes(marker)) refuse(fill(texts.proof_marker, { marker }));
      const body = proofComment(pr.head, proof);
      const normalize = (text: string) => text.replace(/\r\n/g, "\n").trimEnd();
      const hasBody = (observed: Bag | null) => observed?.comments.some((comment: Bag) => normalize(comment.body) === normalize(body));
      const result = { pr: identity(pr), head: pr.head };
      if (hasBody(pr)) return { status: "already_posted", ...result };
      try {
        run("gh", ["pr", "comment", String(pr.n), "-R", repo, "--body-file", "-"], body);
      } catch (error) {
        if (hasBody(tryReadPr(() => findPr(repo, { n: pr.n }, texts)))) return { status: "already_posted", ...result };
        throw new FinishIssue("uncertain", (error as Error).message, identity(pr));
      }
      return { status: "posted", ...result };
    } finally {
      release?.();
    }
  } catch (error) {
    return finishFailure(error);
  }
}

export function formatProofPost(result: ProofPostResult, texts: Bag): string {
  if (!("head" in result)) throw Error(result.message);
  return fill(texts.proof_posted, { ...result.pr, head: result.head.slice(0, 7) });
}

export async function postProof(cfg: Bag, a: Partial<Omit<ProofPostParams, "effort">>, conf = loadBurst(cfg)): Promise<string> {
  const result = await postBurstProof(cfg, { block: process.env.REX_BLOCK, cwd: process.cwd(), target: "", ...a }, conf);
  return formatProofPost(result, conf.texts.finish_commands);
}
