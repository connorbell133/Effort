// Finishing a burst through rex-effort: `pr`, `checks`, `done` without an argument, and `proof post`.
// Each reads the burst's own record (its checkout, branch, base, report and checks) so an agent never
// needs raw git or gh to finish, and each judges with the engine's own `unmet`.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { loadState, record, successor, type Bag } from "./core.ts";
import { branch, changedSince, proofOf, repoOf, ticketIds, topLevel } from "./gitinfo.ts";
import { fill, loadBurst } from "./burst.ts";
import { recorderConf } from "./recorder.ts";
import { runCheck, unmet } from "./model.ts";

const options = { encoding: "utf8" as const, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 };
function run(cmd: string, args: string[], input?: string, keep = false): string {
  try {
    return execFileSync(cmd, args, { ...options, input, stdio: ["pipe", "pipe", "pipe"] }).trimEnd();
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message: string };
    if (keep && err.stdout) return err.stdout.trimEnd();
    throw Error(`${cmd} ${args.slice(0, 2).join(" ")}: ${(err.stderr || err.message).trim().slice(0, 500)}`);
  }
}
const gh = (...args: string[]) => run("gh", args);
const git = (cwd: string, ...args: string[]) => run("git", ["-C", cwd, ...args]);

/** The calling block's burst record: what it was started on. Null for a block no burst started. */
export function callerBurst(cfg: Bag): { id: string; rec: Bag | null } {
  const env = process.env.REX_BLOCK;
  if (!env) throw Error("run this in the agent's block ($REX_BLOCK is not set)");
  if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
  const st = loadState(cfg),
    id = successor(st, env);
  return { id, rec: st.spawned[id] ?? null };
}
function requireBurst(cfg: Bag, texts: Bag): { id: string; rec: Bag } {
  const { id, rec } = callerBurst(cfg);
  if (!rec?.dir) throw Error(texts.not_burst);
  return { id, rec };
}

const PR_FIELDS =
  "number url title state isDraft headRefName headRefOid baseRefName commits(last:1){nodes{commit{statusCheckRollup{state}}}} comments(last:10){nodes{body url}}";
const BY_BRANCH = `query($owner:String!,$name:String!,$head:String!){repository(owner:$owner,name:$name){pullRequests(headRefName:$head,first:10,orderBy:{field:CREATED_AT,direction:DESC}){nodes{${PR_FIELDS}}}}}`;
const BY_NUMBER = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){${PR_FIELDS}}}}`;

// comments(last:10), as fetchPrs reads them: proof the engine does not see is not proof here either.
/** A PR as the engine sees it: `n`, `state`, `ci` (its head's check rollup), `head`, `rec` (the proof comment). */
export function findPr(repo: string, by: { branch?: string; n?: number }, marker?: string | null): Bag | null {
  const [owner, name] = repo.split("/");
  const args = ["api", "graphql", "-f", "query=" + (by.n ? BY_NUMBER : BY_BRANCH), "-f", "owner=" + owner, "-f", "name=" + name];
  if (by.n) args.push("-F", "n=" + by.n);
  else args.push("-f", "head=" + by.branch);
  const data = JSON.parse(gh(...args)).data?.repository;
  const nodes: Bag[] = by.n ? [data?.pullRequest].filter(Boolean) : data?.pullRequests?.nodes ?? [];
  const p = nodes.find((p) => p.state === "OPEN") ?? nodes[0];
  if (!p) return null;
  return {
    repo,
    n: p.number,
    url: p.url,
    title: p.title,
    state: p.state,
    draft: p.isDraft,
    branch: p.headRefName,
    base: p.baseRefName,
    head: p.headRefOid,
    ci: p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state || "",
    rec: proofOf(p.comments?.nodes ?? [], marker),
  };
}

function githubRepo(dir: string): string {
  const repo = repoOf(dir)[1];
  if (!repo) throw Error(dir + " has no GitHub origin");
  return repo;
}
const proofMarker = (cfg: Bag): string => (recorderConf(cfg) || cfg).proof_marker;

/** What the engine will judge left for this burst, as `[check, text]`: its finish checks, against its PR. */
export async function judge(cfg: Bag, conf: Bag, name: string, rec: Bag, pr: Bag | null): Promise<[string, string][]> {
  if (pr?.rec) pr.proof_ok = !(await changedSince(pr, pr.rec.sha, {})).length;
  const left = unmet({ name, spawn: rec, prs: pr ? [pr] : [] }, conf.check_commands, conf.texts);
  if (rec.report && !existsSync(rec.report) && !left.some(([c]) => c === "report"))
    left.unshift(["report", fill(conf.texts.left.report, { report: rec.report, name })]);
  return left;
}

function burstPr(cfg: Bag, rec: Bag): Bag | null {
  if (!rec.branch) return null;
  return findPr(githubRepo(rec.dir), { branch: rec.branch }, proofMarker(cfg));
}

/** `rex-effort pr`: push the burst's branch and open or update its PR, titled with its name or ticket, on its base. */
export function openPr(cfg: Bag, a: Bag, conf = loadBurst(cfg)): string {
  const texts = conf.texts.finish_commands;
  const { rec } = requireBurst(cfg, texts);
  const vars = { name: rec.name, branch: rec.branch || "", current: "", base: rec.base || "" };
  if (rec.shared) throw Error(fill(texts.pr_helper, vars));
  const current = branch(rec.dir);
  vars.current = current || "(detached)";
  if (!rec.branch || current !== rec.branch || ["main", "master", rec.base].includes(rec.branch))
    throw Error(fill(texts.pr_branch, vars));
  const repo = githubRepo(rec.dir);
  const label = ticketIds(cfg.ticket, rec.name.toUpperCase())[0] || rec.name;
  const has = (t: string) => t.toUpperCase().includes(label.toUpperCase());
  // A burst's task can be a whole brief: only its first line, clipped, goes in a title.
  const line = String(rec.task || "").trim().split("\n")[0].trim();
  const task = line.length > 80 ? line.slice(0, 79).trimEnd() + "…" : line;
  const title = a.title ? (has(a.title) ? a.title : label + ": " + a.title) : task ? label + ": " + task : label;
  // A ref the burst was made from: a branch goes to gh as it is; HEAD or a commit leaves the repository's default.
  const base = String(rec.base || "").replace(/^origin\//, "");
  const named = base && base !== "HEAD" && !/^[0-9a-f]{7,40}$/.test(base) ? base : "";
  git(rec.dir, "push", "-u", "origin", rec.branch);
  const changes = git(rec.dir, "status", "--porcelain").split("\n").filter(Boolean).length;
  const after = changes ? "\n" + fill(texts.pr_uncommitted, { n: changes }) : "";
  const pr = findPr(repo, { branch: rec.branch });
  if (pr?.state === "MERGED") throw Error(fill(texts.pr_merged, { n: pr.n, url: pr.url }));
  if (pr?.state === "OPEN") {
    if (a.title && pr.title !== title) gh("pr", "edit", String(pr.n), "-R", repo, "--title", title);
    return `pushed ${rec.branch}; #${pr.n} updated: ${pr.url}${after}`;
  }
  const body = a.body ?? fill(texts.pr_body, { name: rec.name, task: rec.task || "", base: named || "the default branch" });
  const url = gh(
    "pr", "create", "-R", repo, "--head", rec.branch, "--title", title, "--body", body,
    ...(named ? ["--base", named] : []),
    ...(a.draft ? ["--draft"] : []),
  ).split("\n").at(-1);
  return `pushed ${rec.branch}; opened ${url}${after}`;
}

/** The PR's GitHub checks: name, bucket, link, and the tail of a failing job's log. */
export function prChecks(pr: Bag, tail = 25): Bag[] {
  // gh exits 8 while a check is pending and 1 when one fails, still printing them all; a PR with no
  // checks at all exits 1 with nothing on stdout ("no checks reported").
  let rows: Bag[] = [];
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

const PENDING = new Set(["PENDING", "EXPECTED"]);

/** `rex-effort checks`: the burst's PR checks and failing logs, then exactly what the engine judges left. */
export async function checksReport(cfg: Bag, a: Bag, conf = loadBurst(cfg), poll = 15_000): Promise<{ text: string; left: number }> {
  const texts = conf.texts.finish_commands;
  const { rec } = requireBurst(cfg, texts);
  let pr = burstPr(cfg, rec);
  while (a.wait && pr?.state === "OPEN" && PENDING.has(pr.ci)) {
    console.error(`#${pr.n}: checks ${pr.ci.toLowerCase()}, waiting…`);
    await delay(poll);
    pr = burstPr(cfg, rec);
  }
  const rows = pr?.state === "OPEN" ? prChecks(pr) : [];
  const left = await judge(cfg, conf, rec.name, rec, pr);
  // The effort's own merge gates that are commands, run as the engine runs them.
  const gates = (cfg.merge_ready || [])
    .filter((c: string) => Object.hasOwn(conf.check_commands || {}, c))
    .map((c: string) => {
      const [ok, out] = pr ? runCheck(conf.check_commands[c], rec.dir, { REX_EFFORT_PR: String(pr.n), REX_EFFORT_DIR: rec.dir }) : [false, "no PR"];
      return { name: c, ok, output: out };
    });
  const finish = (rec.checks || []).map((c: string) => ({ name: c, ok: !left.some(([k]) => k === c), left: left.find(([k]) => k === c)?.[1] ?? null }));
  if (a.json)
    return {
      text: JSON.stringify({ pr: pr && { n: pr.n, url: pr.url, state: pr.state, ci: pr.ci, head: pr.head, proof: pr.rec, proof_ok: !!pr.proof_ok }, checks: rows, finish, merge_gates: gates, left: left.map(([, t]) => t) }),
      left: left.length,
    };
  const out: string[] = [pr ? `#${pr.n} ${pr.state.toLowerCase()}${pr.draft ? " draft" : ""}, checks ${pr.ci.toLowerCase() || "none"}: ${pr.url}` : texts.no_pr];
  for (const r of rows) {
    out.push(`  ${r.bucket.padEnd(8)} ${r.workflow ? r.workflow + " / " : ""}${r.name}${r.link ? "  " + r.link : ""}`);
    if (r.log) out.push(...r.log.split("\n").map((l: string) => "      " + l));
  }
  for (const f of finish) out.push(`${f.ok ? "✓" : "✗"} ${f.name}${f.left ? ": " + f.left : ""}`);
  for (const g of gates) out.push(`${g.ok ? "✓" : "✗"} ${g.name} (merge gate)${g.output ? ": " + g.output : ""}`);
  out.push(left.length ? fill(texts.left_summary, { left: left.map(([, t]) => t).join("; ") }) : texts.nothing_left);
  return { text: out.join("\n"), left: left.length };
}

/** `rex-effort done` with no argument: the burst's report, recorded only once nothing is left. */
export async function doneDefault(cfg: Bag, conf = loadBurst(cfg)): Promise<{ text: string; recorded: boolean }> {
  const texts = conf.texts.finish_commands;
  const { id, rec } = callerBurst(cfg);
  if (!rec?.report) return { text: "", recorded: false };
  // Only a check other than the report needs the PR: a report-only burst (or one in a checkout with no
  // GitHub origin) records without asking GitHub.
  const needsPr = (rec.checks || []).some((c: string) => c !== "report");
  const left = await judge(cfg, conf, rec.name, rec, needsPr && rec.branch && rec.dir ? burstPr(cfg, rec) : null);
  if (left.length) return { text: fill(texts.done_left, { name: rec.name, left: left.map(([, t]) => t).join("; ") }), recorded: false };
  record(cfg, "done", { by: id, block: id, name: rec.name, text: rec.report });
  return { text: "done recorded for " + rec.name + ": the engine tells the orchestrator", recorded: true };
}

/** The proof comment in the format the proof check reads: the head commit on its first line, the marker in its body. */
export function proofComment(head: string, proof: string): string {
  return `Proof of ${head}\n\n${proof.trim()}\n`;
}

/** `rex-effort proof post FILE|URL [--pr N]`: post proof of the PR's head commit. */
export function postProof(cfg: Bag, a: Bag, conf = loadBurst(cfg)): string {
  const texts = conf.texts.finish_commands;
  let rec: Bag | null = null;
  try {
    rec = callerBurst(cfg).rec;
  } catch {
    /* a human or script can post proof outside a block */
  }
  const dir = topLevel(process.cwd()) || rec?.dir;
  if (!dir) throw Error(texts.not_burst);
  const marker = proofMarker(cfg);
  const repo = githubRepo(dir);
  const here = branch(dir);
  const pr = findPr(repo, a.pr ? { n: a.pr } : { branch: here }, marker);
  if (!pr) throw Error(texts.no_pr);
  if (pr.state !== "OPEN") throw Error(fill(texts.proof_closed, { n: pr.n, state: pr.state.toLowerCase() }));
  if (pr.branch === here) {
    const local = git(dir, "rev-parse", "HEAD");
    if (local !== pr.head) throw Error(fill(texts.proof_unpushed, { n: pr.n, local: local.slice(0, 7), head: pr.head.slice(0, 7) }));
  }
  let proof = String(a.target ?? "");
  if (!/^https?:\/\//.test(proof)) {
    if (!proof || !statSync(proof, { throwIfNoEntry: false })?.isFile()) throw Error(fill(texts.proof_target, { target: proof }));
    const bytes = readFileSync(proof);
    if (bytes.includes(0)) throw Error(fill(texts.proof_binary, { file: proof, marker }));
    proof = bytes.toString("utf8");
  }
  if (marker && !proof.includes(marker)) throw Error(fill(texts.proof_marker, { marker }));
  const body = proofComment(pr.head, proof);
  run("gh", ["pr", "comment", String(pr.n), "-R", repo, "--body-file", "-"], body);
  return `proof of ${pr.head.slice(0, 7)} posted on #${pr.n}: ${pr.url}`;
}
