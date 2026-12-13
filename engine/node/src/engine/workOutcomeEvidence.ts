import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { blockChain } from "../shared/blockChain.ts";
import type { FinishContract, LaunchEvidence, PullState, RoundEvidence, WorkPrEvidence } from "../shared/workOutcomes.ts";
import { hasFinishContract } from "../shared/workOutcomes.ts";
import { loadState, successor, tryUpdateState, updateState, workRound, type Bag } from "./core.ts";
import { branch, checkoutOf, repoOf } from "./gitinfo.ts";
import { commandTimeout } from "./commandDeadline.ts";

export const PR_FINISH_CHECKS = ["pr", "green", "proof"];
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const timestamp = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const digest = (command: unknown): string | undefined => typeof command === "string" ? sha(command) : undefined;

interface LaunchContext {
  finish: FinishContract;
  repository: string | null;
  branch: string | null;
  initialHead: string | null;
}

interface StoredLaunch extends Omit<LaunchEvidence, "finish">, LaunchContext {}
export interface CurrentWork extends LaunchContext {
  id: string;
  block: string;
  round: number;
  launchedAt: string | null;
  doneAt?: string;
}

const githubName = (value: string) => value.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/i)?.[1].toLowerCase() ?? null;
const git = (dir: string, args: string[], timeout = 2000) => spawnSync("git", ["-C", dir, ...args], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], killSignal: "SIGKILL", ...commandTimeout(timeout),
});
const validHead = (head: unknown): head is string => typeof head === "string" && /^[\da-f]{40,64}$/i.test(head);

export function freezeFinishContract(checks: readonly string[], commands: Bag = {}, checkout?: string, checkoutBranch?: string | null): LaunchContext {
  const expectsPr = checks.some(check => PR_FINISH_CHECKS.includes(check));
  const finish: FinishContract = { version: 1, intent: expectsPr ? "unknown" : "local_only", checks: [...checks], custom: {} };
  for (const name of checks) {
    if (["report", ...PR_FINISH_CHECKS].includes(name) || !Object.hasOwn(commands, name)) continue;
    const sum = digest(commands[name]);
    if (sum) Object.defineProperty(finish.custom, name, { value: sum, enumerable: true });
  }
  let repository: string | null = null, initialHead: string | null = null;
  try {
    if (expectsPr && checkout && checkoutOf(checkout)[1]) {
      const deadline = Date.now() + 2000;
      const remote = git(checkout, ["remote", "get-url", "origin"]);
      if (remote.status === 0) repository = githubName(remote.stdout.trim());
      if (repository) {
        finish.intent = "pr";
        // Setup and checkout hooks can advance the commit supplied to `worktree add` or `switch`.
        const remaining = deadline - Date.now();
        if (remaining > 0) {
          const head = git(checkout, ["rev-parse", "--verify", "HEAD"], remaining).stdout?.trim();
          if (validHead(head)) initialHead = head.toLowerCase();
        }
      } else if (remote.status === 0 || remote.status === 2) {
        // `remote get-url` returns 2 for a missing remote, distinct from an unreadable checkout.
        finish.intent = "local_only";
        finish.checks = checks.filter(check => !PR_FINISH_CHECKS.includes(check));
      }
    }
  } catch { /* A launch can proceed without positive repository evidence. */ }
  return { finish, repository, branch: checkoutBranch ?? null, initialHead };
}

export function rememberWorkLaunch(state: Bag, id: string, launchedAt: string, context: LaunchContext) {
  try {
    const launches = (state.work_outcomes ??= {}) as Record<string, StoredLaunch>;
    if (typeof launches !== "object" || Array.isArray(launches)) return;
    const initialRound = workRound(state, id).number;
    launches[id] ??= { id, launchedAt, ...context, initialRound, currentRound: initialRound, rounds: [] };
  } catch { /* A measurement record cannot prevent a successful launch. */ }
}

const stored = (state: Bag, block: string): StoredLaunch | undefined => {
  const row = state.spawned?.[block] ?? state.archived?.[block];
  const id = row?.outcome_id ?? blockChain(state, block).reverse().find(id => Object.hasOwn(state.work_outcomes ?? {}, id));
  const found = typeof id === "string" && Object.hasOwn(state.work_outcomes ?? {}, id) ? state.work_outcomes[id] : undefined;
  return hasFinishContract(found?.finish) && Array.isArray(found.rounds) ? found : undefined;
};

function currentWork(state: Bag, block: string): CurrentWork | undefined {
  const live = successor(state, block);
  const launch = stored(state, live);
  if (!launch) return;
  const { id, finish, repository, branch, initialHead, launchedAt } = launch;
  const round = workRound(state, live);
  return { id, finish, repository, branch, initialHead, launchedAt, block: live, round: round.number, doneAt: round.done?.at };
}

export function captureCurrentWork(cfg: Bag, block: string): CurrentWork | undefined {
  try { return currentWork(loadState(cfg), block); }
  catch { /* Metrics do not gate the finish commands. */ }
}

function roundEvidence(launch: StoredLaunch, round: number): RoundEvidence {
  let evidence = launch.rounds.find(row => row.round === round);
  if (!evidence) { evidence = { round }; launch.rounds.push(evidence); }
  launch.currentRound = Math.max(launch.currentRound, round);
  return evidence;
}

export function rememberWorkVerdict(state: Bag, block: string, verdict: { round: number; verdict: "accepted" | "rejected"; at: string }) {
  try {
    const launch = stored(state, block);
    if (launch) roundEvidence(launch, verdict.round).verdict = { status: verdict.verdict, at: verdict.at };
  } catch { /* A measurement record cannot prevent a work verdict. */ }
}

export interface ObservedPr {
  repo?: string;
  n?: number;
  branch?: string;
  head?: string;
  state?: string;
  observedAt?: number | null;
  closed?: string | null;
  crossRepository?: boolean;
  ci?: string;
  rec?: { sha?: string } | null;
}

interface CheckoutEvidence { head: string | null; branch: string | null; repository: string | null }

export function checkoutEvidence(dir?: string | null): CheckoutEvidence {
  try {
    if (dir) {
      const remote = git(dir, ["remote", "get-url", "origin"]), tip = git(dir, ["rev-parse", "--verify", "HEAD"]);
      return {
        repository: remote.status === 0 ? githubName(remote.stdout.trim()) : null,
        branch: branch(dir) || null,
        head: tip.status === 0 && validHead(tip.stdout.trim()) ? tip.stdout.trim().toLowerCase() : null,
      };
    }
  } catch { /* An unreadable checkout supplies no evidence. */ }
  return { repository: null, branch: null, head: null };
}

function scopesMatch(work: CurrentWork, checkout: CheckoutEvidence): boolean {
  return !!work.repository && checkout.repository === work.repository && !!work.branch && checkout.branch === work.branch;
}

function exactPrMatch(work: CurrentWork, checkout: CheckoutEvidence, pr: ObservedPr): boolean {
  return Number.isSafeInteger(pr.n) && pr.n! > 0 && !pr.crossRepository && scopesMatch(work, checkout)
    && pr.repo?.toLowerCase() === work.repository && pr.branch === work.branch
    && (pr.state === "OPEN" || !timestamp(pr.closed) || !timestamp(work.launchedAt) || pr.closed >= work.launchedAt)
    && !!work.initialHead && !!checkout.head && checkout.head !== work.initialHead && pr.head?.toLowerCase() === checkout.head;
}

export function matchesVerifiedHead(work: CurrentWork | undefined, checkout: CheckoutEvidence, pr: ObservedPr): boolean {
  return !!work && exactPrMatch(work, checkout, pr);
}

function prId(repo: string, n: number): string {
  return sha(`${repo.toLowerCase()}#${n}`);
}

function prEvidence(pr: ObservedPr, at: string, source: WorkPrEvidence["source"], action?: WorkPrEvidence["action"]): WorkPrEvidence | null {
  if (!pr.repo || !Number.isSafeInteger(pr.n) || pr.n! <= 0) return null;
  const state = pr.state?.toLowerCase();
  const head = validHead(pr.head) ? pr.head.toLowerCase() : null;
  const acknowledged = source === "receipt" && head && (action === "created" || action === "updated") ? { head, at, action } : undefined;
  return {
    id: prId(pr.repo, pr.n!), head, state: ["open", "merged", "closed"].includes(state ?? "") ? state as PullState : null,
    observedAt: at, attributedAt: at, source, ...(action ? { action } : {}), ...(acknowledged ? { acknowledged } : {}),
  };
}

function putPr(round: RoundEvidence, evidence: WorkPrEvidence) {
  const links = (round.prs ??= []);
  const current = links.find(pr => pr.id === evidence.id);
  if (!current) { links.push(evidence); return; }
  if (evidence.observedAt >= current.observedAt) {
    current.state = evidence.state ?? current.state;
    current.head = evidence.head ?? current.head;
    current.observedAt = evidence.observedAt;
  }
  if (evidence.attributedAt < current.attributedAt) current.attributedAt = evidence.attributedAt;
  if (evidence.source === "receipt") {
    current.source = "receipt";
    if (!current.action || evidence.action === "created" || (current.action === "associated" && evidence.action === "updated"))
      current.action = evidence.action;
    if (evidence.acknowledged && (!current.acknowledged || evidence.acknowledged.at >= current.acknowledged.at))
      current.acknowledged = evidence.acknowledged;
  }
}

function stillCurrent(state: Bag, work: CurrentWork): boolean {
  const latest = currentWork(state, work.block);
  return latest?.id === work.id && latest.block === work.block && latest.round === work.round;
}

function persist(cfg: Bag, update: (state: Bag) => void, background = false) {
  try {
    if (background) tryUpdateState(cfg, update);
    else updateState(cfg, update);
  } catch { /* Never fail a confirmed product action because its measurement could not be written. */ }
}

/** An acknowledged `pr` operation is stronger evidence than an observed branch or ticket name. */
export function rememberPrReceipt(cfg: Bag, work: CurrentWork | undefined, pr: ObservedPr, action: WorkPrEvidence["action"], at = new Date().toISOString()) {
  if (!work || !pr.repo || work.repository !== pr.repo.toLowerCase() || work.branch !== pr.branch) return;
  const evidence = prEvidence(pr, at, "receipt", action);
  if (!evidence) return;
  persist(cfg, state => {
    if (stillCurrent(state, work)) putPr(roundEvidence(stored(state, work.block)!, work.round), evidence);
  });
}

export interface CheckObservation {
  checkout: CheckoutEvidence;
  report?: string;
  commands: Bag;
  left: readonly (readonly [string, string])[];
  pr: ObservedPr | null;
  at: string;
  exactLookup?: boolean;
}

function verify(work: CurrentWork, observation: CheckObservation): NonNullable<RoundEvidence["verification"]> {
  const { at, checkout, commands, pr, report, left } = observation;
  const { finish } = work;
  const scoped = !!pr && exactPrMatch(work, checkout, pr);
  const base = { at, ...(checkout.head ? { head: checkout.head } : {}), ...(scoped && pr ? { prId: prEvidence(pr, at, "exact_head")?.id } : {}) };
  const checks = finish.checks;
  const configured = Object.entries(finish.custom).every(([name, expected]) => digest(commands[name]) === expected);
  if (!checks.length || !configured || finish.intent === "unknown") return { ...base, status: "unknown" };
  if (checks.some(check => left.some(([name]) => name === check))) return { ...base, status: "pending" };
  if (checks.includes("report")) {
    const stat = report && statSync(report, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || !timestamp(work.launchedAt) || stat.mtimeMs < Date.parse(work.launchedAt))
      return { ...base, status: "unknown" };
  }
  if (checks.some(check => PR_FINISH_CHECKS.includes(check))) {
    if (!scoped || !pr || pr.state === "CLOSED") return { ...base, status: "unknown" };
    if ((checks.includes("green") && pr.ci !== "SUCCESS") || (checks.includes("proof") && pr.rec?.sha?.toLowerCase() !== checkout.head))
      return { ...base, status: "unknown" };
  }
  return { ...base, status: "verified" };
}

function putVerification(round: RoundEvidence, current: NonNullable<RoundEvidence["verification"]>) {
  const previous = round.verification;
  if (previous && previous.at > current.at) return;
  const sameHead = previous?.head === current.head && previous?.prId === current.prId;
  if (previous && sameHead && (previous.status === current.status || (previous.status === "verified" && current.status === "unknown"))) return;
  round.verification = current;
}

export function rememberWorkCheck(cfg: Bag, work: CurrentWork | undefined, observation: CheckObservation) {
  if (!work) return;
  persist(cfg, state => {
    if (!stillCurrent(state, work)) return;
    const round = roundEvidence(stored(state, work.block)!, work.round);
    const { at, checkout, exactLookup, pr } = observation;
    putVerification(round, verify(work, observation));
    if (work.doneAt && pr && exactPrMatch(work, checkout, pr)) {
      const evidence = prEvidence(pr, at, "exact_head");
      if (evidence) putPr(round, evidence);
    } else if (!pr && exactLookup && scopesMatch(work, checkout) && (!round.noPrAt || round.noPrAt < at)) round.noPrAt = at;
  });
}

/** `done` can advance the work round as it records its verified completion. A competing send cannot inherit it. */
export function rememberCompletedWork(cfg: Bag, work: CurrentWork, text: string, observation: CheckObservation) {
  persist(cfg, state => {
    const current = currentWork(state, work.block);
    if (!current || current.id !== work.id || current.block !== work.block
      || (current.round !== work.round + 1 && current.round !== work.round)) return;
    const done = workRound(state, current.block).done;
    if (done?.digest !== sha(text.trim())) return;
    const launch = stored(state, current.block)!;
    const round = roundEvidence(launch, current.round);
    putVerification(round, verify(current, observation));
    if (!observation.pr || !exactPrMatch(current, observation.checkout, observation.pr)) return;
    const evidence = prEvidence(observation.pr, observation.at, "exact_head");
    if (!evidence) return;

    const previous = current.round === work.round + 1 ? launch.rounds.find(row => row.round === work.round) : undefined;
    const receipt = previous?.prs?.find(pr => pr.id === evidence.id && pr.head === evidence.head);
    const acknowledged = receipt?.acknowledged;
    if (previous?.prs && receipt && acknowledged && acknowledged.head === evidence.head && (!work.doneAt || acknowledged.at > work.doneAt)) {
      // Move the matching receipt once. A prior creation remains in history when a later explicit update confirms a different head.
      const sameAction = receipt.action === acknowledged.action;
      if (sameAction) previous.prs = previous.prs.filter(pr => pr !== receipt);
      putPr(round, { ...evidence, source: "receipt", action: acknowledged.action, acknowledged,
        attributedAt: sameAction ? receipt.attributedAt : acknowledged.at });
    } else putPr(round, evidence);
  });
}

/** The host supplies a real poll time. Cached failures can preserve evidence and cannot mint new attribution. */
export function observeBoardWork(cfg: Bag, snapshot: Bag, blocks: Bag[], checkouts: Bag[], prs: ObservedPr[], commands: Bag, prObservedAt?: string) {
  if (!Object.keys(snapshot.work_outcomes ?? {}).length) return;
  const at = new Date().toISOString();
  const observations = !prObservedAt ? [] : prs.flatMap(pr => {
    // PRs from a memoized list keep its time even when the separate open poll succeeded again.
    const observedAt = pr.observedAt === undefined ? prObservedAt : pr.observedAt && new Date(pr.observedAt * 1000).toISOString();
    return observedAt ? [{ pr, observedAt }] : [];
  });
  const byPath = new Map(checkouts.map(row => [row.path, row]));
  const rows = blocks.flatMap(block => {
    const work = currentWork(snapshot, block.id);
    if (!work) return [];
    const checkout = byPath.get(block.top);
    const local: CheckoutEvidence = checkout ? {
      head: validHead(checkout.head) ? checkout.head.toLowerCase() : null,
      branch: checkout.branch || null, repository: repoOf(checkout.main)[1]?.toLowerCase() ?? null,
    } : { head: null, branch: null, repository: null };
    const done = !!work.doneAt && block.signal?.action === "done" && block.signal.at === work.doneAt;
    const candidates = done ? observations.filter(({ pr, observedAt }) =>
      (!work.launchedAt || observedAt >= work.launchedAt) && exactPrMatch(work, local, pr)) : [];
    return [{ work, block, local, candidates, done }];
  });
  if (!rows.length && !prObservedAt) return;
  persist(cfg, state => {
    if (prObservedAt) {
      const fresh = new Map(observations.flatMap(({ pr, observedAt }) => {
        const observed = prEvidence(pr, observedAt, "exact_head");
        return observed ? [[observed.id, observed] as const] : [];
      }));
      for (const launch of Object.values<StoredLaunch>(state.work_outcomes ?? {})) {
        for (const round of launch.rounds ?? []) for (const known of round.prs ?? []) {
          const observed = fresh.get(known.id);
          if (!observed || observed.observedAt <= known.observedAt) continue;
          known.observedAt = observed.observedAt;
          known.state = observed.state ?? known.state;
          known.head = observed.head ?? known.head;
        }
      }
    }
    for (const { work, block, local, candidates, done } of rows) {
      const sawDone = done && block.left && !block.verdict;
      if (!stillCurrent(state, work) || (!candidates.length && !sawDone)) continue;
      const round = roundEvidence(stored(state, work.block)!, work.round);
      const candidateIds = new Set(candidates.map(({ pr }) => prId(pr.repo!, pr.n!)));
      if (candidateIds.size > 1) round.ambiguous = true;
      const candidate = candidateIds.size === 1 ? candidates[0] : undefined;
      if (candidate) {
        const evidence = prEvidence(candidate.pr, candidate.observedAt, "exact_head");
        if (evidence) putPr(round, evidence);
      }
      if (!sawDone || (work.finish.intent === "pr" && !prObservedAt)) continue;
      const verification = verify(work, {
        at: work.finish.intent === "pr" ? candidate?.observedAt ?? prObservedAt! : at,
        checkout: local, pr: candidate?.pr ?? null, report: block.spawn?.report, commands, left: block.left,
      });
      putVerification(round, verification);
    }
  }, true);
}

export function readWorkOutcomeEvidence(cfg: Bag): LaunchEvidence[] {
  const state = loadState(cfg);
  const out = new Map<string, LaunchEvidence>();
  for (const [id, launch] of Object.entries<StoredLaunch>(state.work_outcomes ?? {})) {
    if (id === launch?.id && hasFinishContract(launch.finish) && Array.isArray(launch.rounds)) {
      const { launchedAt, finish, currentRound, rounds } = launch;
      const initialRound = launch.initialRound ?? (currentRound === 0 ? 0 : undefined);
      out.set(id, { id, launchedAt, finish, initialRound, currentRound, rounds });
    }
  }
  for (const [block, row] of Object.entries<Bag>({ ...state.archived, ...state.spawned })) {
    if (successor(state, block) !== block) continue;
    const modern = stored(state, block);
    const work = workRound(state, block);
    const currentRound = work.number;
    const currentRoundStartedAt = [work.startedAt, work.done?.at].find(timestamp);
    if (modern) {
      const launch = out.get(modern.id);
      if (launch && currentRound >= launch.currentRound) {
        launch.currentRound = currentRound;
        launch.currentRoundStartedAt = currentRoundStartedAt;
      }
      continue;
    }
    // Legacy records establish a burst existed; they do not establish the frozen contract or an attributable PR.
    if (!row.until && !row.request_id) continue;
    const first = blockChain(state, block)[0] ?? block;
    out.set(`legacy:${first}`, { id: `legacy:${first}`, launchedAt: timestamp(row.at) ? row.at : null,
      finish: null, initialRound: currentRound === 0 ? 0 : undefined, currentRound, currentRoundStartedAt, rounds: [], incomplete: true });
  }
  return [...out.values()];
}
