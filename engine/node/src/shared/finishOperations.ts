type Effort = { effort: string };
type BurstCaller = Effort & { block?: string };
type FinishFormat = { format?: "text" | "json" };

// Each GitHub subprocess has a two-minute limit. Allow those calls around the 15-minute push budget.
export const PR_OPEN_TIMEOUT_MS = 25 * 60_000 + 10_000;
export const FINISH_OPERATION_TIMEOUT_MS = 10 * 60_000;

export type PrOpenParams = BurstCaller & FinishFormat & { draft?: boolean; force?: boolean; title?: string; body?: string };
export type PrChecksParams = BurstCaller & FinishFormat & { wait?: boolean };
export type ProofPostParams = BurstCaller & FinishFormat & { cwd: string; target: string; pr?: number };
export type RecordingRequestParams = BurstCaller & { pr: string; recorder?: string; requestId?: string; viaOrchestrator?: boolean };
export type RecordingAnswerParams = BurstCaller & { kind: "recorded" | "record_blocked"; pr: string; text: string; requestId?: string };
export type RecordingLookupParams = BurstCaller & { operation: "recorder.request" | "recorder.answer"; requestId: string };

export type FinishFailure = {
  status: "refused" | "unavailable" | "uncertain";
  message: string;
  pr?: PullRequestIdentity;
  push?: { branch: string; status: "confirmed" };
};
export type PullRequestIdentity = { n: number; url: string };
export type PrOpenResult = FinishFailure | { status: "created" | "updated" | "reconciled"; branch: string; pr: PullRequestIdentity; uncommitted: number; display?: string };
export type ProofPostResult = FinishFailure | { status: "posted" | "already_posted"; pr: PullRequestIdentity; head: string; display?: string };
export type RecordingSuccess = { status: "requested" | "recorded" | "blocked"; pr: string; recorder: string; message: string };
export type RecordingResult = FinishFailure | RecordingSuccess;
export type RecordingReceipt = { operation: RecordingLookupParams["operation"]; requestId: string; result: RecordingResult };

export type CheckedPullRequest = PullRequestIdentity & {
  state: string;
  draft: boolean;
  ci: string;
  head: string;
  proof: { sha: string; url: string } | null;
  proof_ok: boolean;
};
export type CheckRow = { name: string; bucket: string; link?: string; workflow?: string; log?: string };
export type PrChecksReport = {
  status: "checked";
  availability: "pr" | "local_only" | "no_branch" | "missing";
  name: string;
  dir: string;
  pr: CheckedPullRequest | null;
  checks: CheckRow[];
  finish: { name: string; ok: boolean; left: string | null }[];
  merge_gates: { name: string; ok: boolean; output: string }[];
  left: string[];
  display?: string;
};
export type PrChecksResult = FinishFailure | PrChecksReport;
export type PrStatusResult = FinishFailure | { status: "observed"; pr: { n: number; state: string; ci: string } | null; message?: string };

export type FinishOperations = {
  "pr.open": [PrOpenParams, PrOpenResult];
  "pr.checks": [PrChecksParams, PrChecksResult];
  "pr.status": [BurstCaller, PrStatusResult];
  "proof.post": [ProofPostParams, ProofPostResult];
  "proof.scope": [ProofPostParams, FinishFailure | { mode: "hosted" | "caller" }];
  "recorder.request": [RecordingRequestParams, RecordingResult];
  "recorder.answer": [RecordingAnswerParams, RecordingResult];
  "recorder.lookup": [RecordingLookupParams, RecordingReceipt | null];
};
