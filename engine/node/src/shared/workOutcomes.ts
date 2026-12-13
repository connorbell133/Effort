/** Local evidence. Consumers may aggregate these identifiers, and omit them from exported reports. */
export type WorkIntent = "pr" | "local_only" | "unknown";
export type PullState = "open" | "closed" | "merged";
export type WorkVerification = "verified" | "accepted" | "rejected" | "pending" | "unknown";
export const CONVERSION_WINDOW_MS = 24 * 60 * 60_000;

export interface FinishContract {
  version: 1;
  intent: WorkIntent;
  checks: string[];
  /** Digests detect changed custom commands without copying their text into outcome records. */
  custom: Record<string, string>;
}

export function hasFinishContract(value: unknown): value is FinishContract {
  if (!value || typeof value !== "object") return false;
  const found = value as Partial<FinishContract>;
  return found.version === 1 && ["pr", "local_only", "unknown"].includes(found.intent ?? "")
    && Array.isArray(found.checks) && found.checks.every(check => typeof check === "string")
    && !!found.custom && typeof found.custom === "object";
}

export interface WorkPrEvidence {
  id: string;
  head: string | null;
  state: PullState | null;
  observedAt: string;
  source: "receipt" | "exact_head";
  action?: "created" | "updated" | "associated";
  /** An explicit write receipt keeps its own head when later polls refresh the PR. */
  acknowledged?: { head: string; at: string; action: "created" | "updated" };
  /** The earliest observation that ties this PR to this work round. */
  attributedAt: string;
}

export interface RoundEvidence {
  round: number;
  verdict?: { status: "accepted" | "rejected"; at: string };
  verification?: { status: "verified" | "pending" | "unknown"; at: string; head?: string; prId?: string };
  prs?: WorkPrEvidence[];
  /** A successful exact branch lookup with no candidates. A stale/failed poll cannot set it. */
  noPrAt?: string;
  ambiguous?: boolean;
}

export interface LaunchEvidence {
  id: string;
  launchedAt: string | null;
  finish: FinishContract | null;
  initialRound?: number;
  currentRound: number;
  currentRoundStartedAt?: string;
  rounds: RoundEvidence[];
  incomplete?: boolean;
}

export type PrAssociation = "new" | "updated" | "shared" | "identified" | "none" | "unknown" | "ambiguous";
export type Conversion = "converted" | "not_converted" | "immature" | "unknown" | "not_applicable";

export interface RoundOutcome {
  launchId: string;
  round: number;
  current: boolean;
  launchedAt: string | null;
  observedAt: string | null;
  observationAgeMs: number | null;
  incomplete: boolean;
  intent: WorkIntent;
  checks: string[];
  verification: WorkVerification;
  association: PrAssociation;
  pullRequests: Array<{ id: string; association: PrAssociation; state: PullState | null; observedAt: string; attributedAt: string }>;
}

const millis = (time: string | null | undefined) => time ? Date.parse(time) : NaN;
const latest = (times: (string | null | undefined)[]) =>
  times.filter((time): time is string => Number.isFinite(millis(time))).sort((a, b) => millis(b) - millis(a))[0] ?? null;

function attributed(evidence: RoundEvidence): WorkPrEvidence[] {
  const receipts = (evidence.prs ?? []).filter(pr => pr.source === "receipt");
  if (receipts.length) return receipts;
  const exact = (evidence.prs ?? []).filter(pr => pr.source === "exact_head");
  return evidence.ambiguous || new Set(exact.map(pr => pr.id)).size > 1 ? [] : exact;
}

export function workRoundOutcomes(launches: readonly LaunchEvidence[], now: number, { includeUnobservedCurrent = true } = {}) {
  const contributors = new Map<string, Set<string>>();
  for (const launch of launches) for (const round of launch.rounds) for (const pr of attributed(round)) {
    const ids = contributors.get(pr.id) ?? new Set<string>();
    ids.add(launch.id);
    contributors.set(pr.id, ids);
  }
  const rounds: RoundOutcome[] = [];
  const launches24h: { launchId: string; launchedAt: string | null; intent: WorkIntent; status: Conversion }[] = [];
  for (const launch of launches) {
    const intent = launch.finish?.intent ?? "unknown";
    const cutoff = millis(launch.launchedAt) + CONVERSION_WINDOW_MS;
    const cohort = [...launch.rounds];
    if (includeUnobservedCurrent && !cohort.some(round => round.round === launch.currentRound)) cohort.push({ round: launch.currentRound });
    for (const round of cohort) {
      const linked = attributed(round);
      const pullRequests = linked.map((pr): RoundOutcome["pullRequests"][number] => ({
        id: pr.id, state: pr.state, observedAt: pr.observedAt, attributedAt: pr.attributedAt,
        association: pr.action === "created" ? "new" : pr.action === "updated" ? "updated"
          : (contributors.get(pr.id)?.size ?? 0) > 1 ? "shared" : "identified",
      }));
      const observedAt = latest([round.verdict?.at, round.verification?.at, round.noPrAt, ...pullRequests.map(pr => pr.observedAt)]);
      const check = round.verification;
      const checkedPr = linked.find(pr => pr.id === check?.prId);
      const headChanged = check?.status === "verified" && checkedPr?.head && checkedPr.head !== check.head;
      const verification = round.verdict?.status ?? (headChanged ? "unknown" : check?.status ?? "unknown");
      rounds.push({
        launchId: launch.id, round: round.round, current: round.round === launch.currentRound,
        launchedAt: launch.launchedAt, intent, checks: launch.finish?.checks ?? [],
        observedAt, observationAgeMs: observedAt ? Math.max(0, now - millis(observedAt)) : null,
        incomplete: !!launch.incomplete || !launch.finish, verification,
        association: pullRequests.length === 1 ? pullRequests[0]!.association : pullRequests.length > 1 ? "identified"
          : round.ambiguous || (round.prs?.length ?? 0) > 1 ? "ambiguous" : round.noPrAt ? "none" : "unknown",
        pullRequests,
      });
    }
    const status = intent === "local_only" ? "not_applicable"
      : intent === "unknown" || !Number.isFinite(cutoff) ? "unknown"
      : now < cutoff ? "immature"
      : cohort.some(round => attributed(round).some(pr => millis(pr.attributedAt) >= millis(launch.launchedAt) && millis(pr.attributedAt) <= cutoff))
        ? "converted"
      : !launch.incomplete && cohort.some(round => millis(round.noPrAt) >= cutoff)
        && cohort.every(round => !round.ambiguous && !round.prs?.length) ? "not_converted" : "unknown";
    launches24h.push({ launchId: launch.id, launchedAt: launch.launchedAt, intent, status });
  }
  const count = (status: Conversion) => launches24h.filter(row => row.status === status).length;
  const converted = count("converted"), notConverted = count("not_converted");
  const unknownMatured = launches24h.filter(row => row.intent === "pr" && row.status === "unknown"
    && millis(row.launchedAt) + CONVERSION_WINDOW_MS <= now).length;
  return {
    rounds, distinctPrs: contributors.size, launches24h,
    conversion24h: {
      converted, notConverted, immature: count("immature"), unknown: count("unknown"), localOnly: count("not_applicable"),
      knownMatured: converted + notConverted, unknownMatured,
    },
  };
}
