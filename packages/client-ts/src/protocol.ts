import type { ProvisioningOperations } from "./provisioning.js";
import type { WireContracts, WireParams, WireResult } from "./contract.generated.js";
export * from "./provisioning.js";
import type { ArchivedInventory, BoardPrDetails, PortfolioPrograms } from "./projections.js";
export * from "./projections.js";
import type { BlockDiffParams, BlockDiffResult } from "./blockDiff.js";
export * from "./blockDiff.js";

export const ENGINE_PROTOCOL_VERSION = 1;
export const operations = [
  "block.send", "block.sendLocal", "signal.ask", "signal.done", "signal.wait",
  "terminal.attach", "terminal.capture", "terminal.history", "terminal.resolve", "terminal.live", "terminal.key", "terminal.answer", "terminal.approve", "terminal.place",
  "terminal.detach", "terminal.reopen", "port.lease", "service.start", "window.run", "window.run.lookup",
  "portfolio", "board", "board.details", "board.focus", "board.itemAction", "board.kickoff", "board.prDetails", "board.recordingHistory", "portfolio.programs", "archived.inventory", "archived.report", "archived", "handoff", "handoff.snapshot", "profiles",
  "settings", "settings.global", "project.config", "notes",
  "effort.create", "effort.init", "effort.project.inspect", "effort.project.assign", "project.inspect", "project.folders", "project.lead.open", "project.provider", "project.git", "project.lead.binding", "provisioning.lookup", "provisioning.resume", "burst.check",
  "burst.cli.resolve", "burst.cli.check", "burst.cli.create",
  "burst.caller.resolve", "burst.caller.check", "burst.caller.create",
  "upkeep.preview", "upkeep.apply", "operation.lookup", "caller.resolve", "checkout.hold", "checkout.tryHold", "checkout.release",
  "checkout.holds", "checkout.writer", "checkout.changed", "checkout.list", "checkout.touched",
  "burst.create", "pr.open", "pr.checks", "pr.status", "proof.post", "proof.scope", "recorder.request",
  "recorder.answer", "recorder.lookup", "checkout.action", "checkout.run", "switch.check", "switch.harness",
  "harness.commands", "harness.models", "harness.profileModels", "harness.catalog",
  "block.diff", "archived.screen", "screen", "call", "block", "poll", "linear-credential-changed",
  "verdict.select", "queue.defer.select", "queue.list", "kickoff.read", "kickoff.ack",
  "verdict.accept", "verdict.reject", "queue.defer", "queue.start", "queue.cancel",
  "queue.move",
  "settings.set", "settings.patch", "settings.unset", "project.config.update", "prompt.read", "prompt.write", "notes.append",
  "transcript.slice", "transcript.image", "transcript.session",
  "diagnostics.incidents.read", "diagnostics.incidents.record", "diagnostics.burst.confirmation", "diagnostics.trace.begin", "diagnostics.trace.end",
  "transcript.resolve",
  "setup.skills", "effort.diagnosis", "settings.editor.set", "settings.editor.patch", "settings.editor.unset", "hosts.routes.set", "hosts.connections.read", "hosts.connections.edit", "hosts.connections.lookup",
] as const;
export type EngineOperation = typeof operations[number];
export const legacyOperations = [
  "portfolio", "board", "archived", "handoff", "screen", "call", "block", "poll", "linear-credential-changed",
] as const satisfies readonly EngineOperation[];

const hostOperations: ReadonlySet<EngineOperation> = new Set<EngineOperation>([
  "settings.set", "settings.patch", "settings.unset", "project.config.update", "prompt.read", "prompt.write", "notes.append",
  "harness.profileModels", "harness.catalog", "operation.lookup", "window.run.lookup", "handoff.snapshot", "archived.screen", "archived.report", "caller.resolve", "terminal.capture", "terminal.history", "terminal.live", "terminal.approve", "upkeep.preview", "upkeep.apply", "profiles", "settings", "settings.global", "project.config", "notes", "checkout.touched",
  "pr.open", "pr.checks", "pr.status", "proof.post", "proof.scope", "recorder.answer", "recorder.lookup", "verdict.select", "verdict.accept", "queue.list", "kickoff.read", "queue.cancel", "queue.move",
  "project.inspect", "project.folders", "project.provider", "project.git", "provisioning.lookup", "provisioning.resume", "block.diff",
  "transcript.slice", "transcript.image", "transcript.session",
  "diagnostics.incidents.read", "diagnostics.incidents.record", "diagnostics.burst.confirmation", "diagnostics.trace.begin", "diagnostics.trace.end",
  "transcript.resolve",
  "setup.skills", "effort.diagnosis", "settings.editor.set", "settings.editor.patch", "settings.editor.unset", "hosts.routes.set", "hosts.connections.read", "hosts.connections.edit", "hosts.connections.lookup",
]);
export const engineOperationNeedsRex = (op: EngineOperation) => !hostOperations.has(op);

export type WireObject = Record<string, unknown>;
export interface BoardRevision {
  host: string;
  epoch: string;
  sequence: number;
  observedAt: string;
}
export type WorkSource = "ready" | "unconfigured" | "disconnected" | "loading" | "unavailable" | "stale";

/** `repo` and `n` identify the pull request together. */
export interface BoardPr extends WireObject {
  repo: string;
  n: number;
  url: string;
  title: string;
  state: "open" | "merged" | "closed";
  draft?: boolean | null;
  ci: "pass" | "fail" | "pending" | null;
  review: string | null;
  merge_ready: boolean;
  tickets: string[];
  block: string | null;
  via: "burst" | "orchestrator" | "ticket" | null;
}

export interface BoardVerdict extends WireObject {
  verdict: "accepted" | "rejected";
  text: string;
  at: string;
  done: string | null;
  by: string | null;
  round?: number;
  delivery?: "sending" | "not_sent" | "unknown" | "sent";
  stale_at?: string | null;
}

export interface BoardBlock extends WireObject {
  /** The current Rex block ID. `agent`, when present, is the ID of its first block. */
  id: string;
  work_round?: number;
  predecessor?: string;
  agent?: string;
  previous?: string[];
  conversation?: string;
  name: string;
  role: "orchestrator" | "agent" | "service" | "shell" | "recorder" | "cockpit";
  needsLeadCheck?: boolean;
  state: string;
  reported_done?: boolean;
  folder: string | null;
  placed: boolean;
  host: string;
  cwd: string;
  ports: number[];
  holds: string[];
  now: string;
  task: string;
  ticket: string | null;
  prs: BoardPr[];
  parent: string | null;
  profile: string | null;
  until: string | null;
  checks: string[];
  unfinished: string | null;
  transcript: string | null;
  brief: string | null;
  report: string | null;
  branch: string | null;
  checkout?: string | null;
  checkout_role?: "writer" | "helper" | null;
  verdict?: BoardVerdict | null;
  owns?: string[];
  harness: string | null;
  since: string | null;
}

export type BoardPromptKey = "up" | "down" | "left" | "right" | "enter" | "esc" | "tab" | "space"
  | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
export interface BoardTerminalPrompt extends WireObject {
  kind: "codex-hooks";
  text: string;
  choices: Array<WireObject & { label: string; keys: BoardPromptKey[]; trust?: boolean }>;
}

export interface BoardInboxItem extends WireObject {
  /** The stable item ID. `generation` can identify a new occurrence of the same item. */
  id: string;
  kind: "ask" | "done" | "merge";
  at?: string;
  generation?: string;
  block: string | null;
  title: string;
  text: string;
  head?: string;
  confirmed_at?: string | null;
  verdict?: BoardVerdict;
  prompt?: BoardTerminalPrompt;
}

export interface BoardTicket extends WireObject {
  /** The ticket identifier, for example EFT-208. */
  id: string;
  title: string;
  state: string;
  parent: string | null;
  prs: string[];
  project?: string;
  team?: string;
  context_folders?: string[];
}

export interface BoardCheckout extends WireObject {
  /** The checkout identity on the Board's host. */
  path: string;
  main: string;
  kind: "main" | "worktree" | "jj" | "folder";
  branch: string | null;
  head: string | null;
  base: string | null;
  base_commit: string | null;
  parent: string | null;
  made_by: string | null;
  by_effort?: boolean;
  fork?: string | null;
  own?: boolean;
  merged_forks?: Array<WireObject & { name: string; branch: string; into: string; commit: string; at: string; files: number }>;
  writer: string | null;
  helpers: string[];
  writers: number;
  blocks: string[];
  changes: number | null;
  pr: (WireObject & { repo: string; n: number; state: string; url: string }) | null;
  orphan: boolean;
  missing: boolean;
  queued?: string[];
  areas?: Record<string, string[]>;
  overlap?: boolean;
  collisions?: Array<WireObject & { path: string; blocks: string[] }>;
  outside?: Array<WireObject & { path: string; block: string; owns: string[] }>;
}

export interface BoardQueueEntry extends WireObject {
  /** The exact queued entry. Older boards can show the entry by name without this mutation identity. */
  identity?: string;
  position: number;
  name: string;
  after: string;
  after_name: string;
  status: "queued" | "starting" | "failed";
  error: string | null;
  task: string;
  profile: string | null;
  checkout: string | null;
  at: string;
}

type BoardActionBlock = WireObject & { block: string; name: string };
/** A recorded action. Its kind, time, and optional block identify a chat card within a Board's effort.
 * This log has no separate unique row ID. The host also returns kinds that the Board does not render.
 */
export interface BoardAction extends WireObject {
  action: string;
  at: string;
  effort?: string;
  by?: string | null;
  cut?: boolean;
  block?: string;
  name?: string;
  text?: string;
  profile?: string | null;
  harness?: string | null;
  branch?: string | null;
  dir?: string | null;
  brief?: string | null;
  report?: string | null;
  task?: string | null;
  source?: WireObject & { host: string; effort: string; block: string };
  screen?: string | null;
  replaced?: boolean;
  keys?: string[];
  retired?: BoardActionBlock[];
  removed?: Array<WireObject & { path: string; branch?: string; pr?: number }> | boolean;
  kept?: Array<WireObject & { path: string; reason?: string }> | string | null;
  forgotten?: BoardActionBlock[];
  session?: string;
  closed?: BoardActionBlock[];
  cleared?: number;
  path?: string;
  repo?: string;
  via?: string | null;
}

export interface Board {
  name: string;
  session: string;
  host: string;
  orchestrator: string | null;
  leadProject?: string;
  blocks: BoardBlock[];
  inbox: BoardInboxItem[];
  prs: BoardPr[];
  checkouts?: BoardCheckout[];
  queue?: BoardQueueEntry[];
  tickets: BoardTicket[];
  actions?: BoardAction[];
  workSources?: { github: WorkSource; linear: WorkSource };
  at: string;
  revision?: BoardRevision;
  notices?: { done: string; ask: string };
  prs_at?: string | null;
  engine?: "serve" | "board" | null;
}
export type TranscriptChanged = EngineParams<"transcript.session"> & { event: "transcript.changed" };
export type RexEvent = { event: string; session?: string; block?: string };

/** A portfolio row keyed by its host and name. */
export interface BoardSummary extends WireObject {
  name: string;
  session: string;
  effort: boolean;
  host: string;
  projectKey?: string;
  projectName?: string;
  projectLeadGeneration?: number;
  isProjectLead?: boolean;
  live: boolean;
  problems: string[];
  needs_you: number;
  live_bursts: number;
  merge_ready: number;
  last_activity: string | null;
  orchestrator: string | null;
  archived: string | null;
  inbox?: BoardInboxItem[] | null;
  activity?: Array<Pick<BoardBlock, "id" | "name" | "role" | "profile" | "state" | "since"> & WireObject> | null;
}

/** Changes to one effort's Board, scoped to the publishing host. */
export type BoardPatch = { effort: Board["name"]; revision?: BoardRevision; boardRevision?: never } & (
  | { home: Board; prs?: never; block?: never; fields?: never }
  | { prs: Board["prs"]; block?: never; fields?: never }
  | { block: BoardBlock["id"]; fields: Partial<BoardBlock> }
  | { fields: Partial<Board> & WireObject }
);
export type Patch = BoardPatch | {
  summary: BoardSummary;
  boardRevision?: BoardRevision;
  effort?: never;
  revision?: never;
  home?: never;
  prs?: never;
  block?: never;
  fields?: never;
};

export type BoardParams = { effort: string };
export type LookupParams = BoardParams & { requestId: string };
export type BurstParams = LookupParams & {
  task: string;
  profile?: string;
  repo?: string;
  dir?: string;
  base?: string;
  name?: string;
  parent?: string;
  after?: string;
  skills?: string[];
  without?: string[];
};
export type BurstCreateReceipt = LookupParams & (
  | { phase: "started"; name: string; block: string; label: string; harness: "settled" | "waiting" }
  | { phase: "queued" | "starting"; name: string; queueId: string; after: string; afterName: string }
  | { phase: "in_progress" | "failed" | "uncertain"; block?: string; message: string }
);
export interface OperationReceipt {
  operation: "burst.create";
  host: string;
  createdAt: string;
  updatedAt: string;
  resources?: { session?: string; block?: string; checkout?: string; queue?: string; thread?: string };
  evidence?: { rexBlock: "present" | "absent" | "unavailable" };
  result: BurstCreateReceipt;
}

type HarnessBlock = { block: string; harness?: string | null };
export type HarnessKind = "claude" | "codex" | "opencode";
export interface SlashCommand {
  name: string;
  description: string;
  source: "built-in" | "personal" | "project" | "plugin";
  sigil?: "$";
}
export interface HarnessModel { id: string; label: string; description: string }
export interface HarnessCatalog { models: HarnessModel[]; efforts: string[] }
export interface BlockModels {
  harness: HarnessKind;
  models: HarnessModel[];
  efforts: string[];
  effortLine?: string;
  fast: boolean;
  current: { model: string | null; effort: string | null; fast: boolean | null };
  channel?: { send: "server" | "typed"; steer: boolean; approvals: boolean; live: boolean };
}

export interface TranscriptQuery {
  log?: string;
  rev?: number;
  before?: number;
  start?: number;
  limit?: number;
  continuity?: { history: string; offset: number; digest: string };
}
export interface TranscriptSlice {
  log: string;
  rev: number;
  total: number;
  start: number;
  messages: WireObject[];
  changed: Array<[number, WireObject]>; // Legacy chat consumers use indexed replacement pairs.
  binding?: { block: string; session: string; kind: string };
  continuity?: TranscriptQuery["continuity"];
  restored?: true;
}
type Effort = { effort: string };
type Block = Effort & { block: string };
type Mutation = Effort & { requestId: string };
type BlockSendBinding = Block & { project: string } & (
  | { kind: "opencode" }
  | { kind: "claude"; session: string }
  | { kind: "codex"; session: string; terminal?: true }
);
type ReopenTarget = { block: string; target?: never } | { target: string; block?: never };
type Receipt<T> =
  | { status: "done"; value: T }
  | { status: "in_progress" | "uncertain"; message: string };

interface TerminalApproval {
  id: number | string;
  kind: "command" | "file";
  command: string | null;
  cwd: string | null;
  reason: string | null;
  files: string[];
  at: string | null;
}

export interface TerminalOperations {
  "terminal.capture": [Block & { lines: number }, { block: string; text: string }];
  "terminal.history": [Block & { query?: TranscriptQuery }, TranscriptSlice];
  "terminal.resolve": [Effort & { target: string }, { block: string; name: string }];
  "terminal.live": [{ block: string }, { approvals: TerminalApproval[]; text: string | null }];
  "terminal.key": [Block & Mutation & { keys: string[] }, Receipt<{ block: string; name: string; keys: string[] }>];
  "terminal.place": [Mutation, Receipt<{ moved: string[] }>];
  "terminal.detach": [Mutation, Receipt<{ moved: string[] }>];
  "terminal.answer": [Block & Mutation & { kind: "codex-hooks"; label: string }, Receipt<{ applied: boolean }>];
  "terminal.approve": [Block & Mutation & { approvalId: number | string; decision: string }, Receipt<{ applied: boolean }>];
  "terminal.reopen": [Mutation & ReopenTarget, Receipt<{ effort: string; block: string; session: string; agent: string; reopened: boolean }>];
  "port.lease": [Block & Mutation, Receipt<{ block: string; name: string; port: number }>];
  "service.start": [Mutation & { name: string; words: string[]; cwd: string; callerBlock?: string },
    Receipt<{ block: string; name: string; port: number; label: string; cwd: string }>];
  "window.run": [Block & Mutation & { command: string; requireCwd?: boolean },
    Receipt<{ session: string; block: string; window?: string }>];
  "window.run.lookup": [WireParams<"window.run.lookup">, WireResult<"window.run.lookup">];
}

type SettingTarget = { scope: SettingsScope; key: string };
type PromptTarget = { effort: string; name: string };
export type SettingsScope = { kind: "global" } | { kind: "effort"; effort: string };

export type SettingRow = { key: string; area: string; value?: unknown; problem: string; source: "project" | "effort" | "global" | "built-in" | "" };
export type Note = { n: number; at: string | null; text: string };
export type PromptFile = { name: string; path: string; text: string; source: "global" | "built-in"; builtin: boolean };
export type ProjectConfig = WireResult<"project.config">;

export type UpkeepAction = "retire" | "sweep" | "close";

export interface UpkeepRequest {
  effort: string;
  action: UpkeepAction;
  block?: string;
  exactBlock?: boolean;
  finishedOnly?: true;
  skip?: string[];
}

export interface UpkeepSelection {
  id: string;
  fingerprint: string;
}

export interface UpkeepResource extends UpkeepSelection {
  label: string;
  skipKey?: string;
}

export interface UpkeepPreview {
  lines: string[];
  resources: UpkeepResource[];
}

export interface UpkeepOutcome {
  id: string;
  label: string;
  status: "applied" | "kept" | "stale" | "failed";
  reason?: string;
}

export interface UpkeepResult {
  lines: string[];
  resources: UpkeepOutcome[];
}

// Keep opaque results unknown until the corresponding contract is published.
export interface CheckoutCaller {
  cwd: string;
  block?: string;
  actor?: string;
}
export type CheckoutCommand =
  | { command: "fork"; name: string; from?: string; base?: string; branch?: string; fromLastCommit?: boolean; askWriter?: boolean }
  | { command: "checkpoint"; what: string }
  | { command: "merge-back"; name: string; resolve?: "parent" | "fork" }
  | { command: "catch-up"; checkout?: string; allowConflicts?: boolean }
  | { command: "abandon"; name: string; force?: boolean };
export interface CheckoutResult {
  command: CheckoutCommand["command"];
  path: string | null;
  parent: string | null;
  branch: string | null;
  commit: string | null;
  state: string | null;
  conflicts: string[];
  output: WireObject;
  text: string;
  exitCode: 0 | 1;
}
export interface SwitchRequest {
  effort: string;
  target: string;
  agent: string;
  model?: string;
  level?: string;
  without?: string[];
  interrupt?: boolean;
  caller?: CheckoutCaller;
  exact?: boolean;
}
export interface SwitchResult {
  block: string;
  previousBlock: string;
  session: string;
  checkout: string | null;
  warnings: string[]; // The current host supplies an array for the renderer.
}
type CheckoutChange = { path: string; how: string[]; committed: boolean };
type CheckoutHold = { block: string; items: string[] };
type CheckoutHoldParams = Effort & { items: string[]; forBlock?: string; caller?: string };
export type ArchivedRow = WireResult<"archived">[number];

type BurstCaller = Effort & { block?: string };
type FinishFormat = { format?: "text" | "json" };

// Each GitHub subprocess has a two-minute limit. Allow those calls around the 15-minute push budget.
export const PR_OPEN_TIMEOUT_MS = 25 * 60_000 + 10_000;
export const FINISH_OPERATION_TIMEOUT_MS = 10 * 60_000;

export type PrOpenParams = BurstCaller & FinishFormat & { draft?: boolean; force?: boolean; title?: string; body?: string };
export type PrChecksParams = WireParams<"pr.checks">;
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

type ReviewCaller = { callerBlock?: string; by?: string };
type WorkSelection = { block: string; expectedRound: number; expectedCheckout: string | null };
export type ReviewSelection = WorkSelection & { expectedAvailability: "live" | "recorded"; expectedDone: string | null };
export type DeferSelection = WorkSelection & { expectedPredecessor: string; expectedPredecessorQueueId: string | null };
type VerdictParams = Effort & ReviewCaller & { block: string; text: string } & Partial<ReviewSelection>;
type QueueSelection = Effort & ReviewCaller & { name: string; expectedQueueId?: string; expectedAfter?: string; expectedCheckout?: string | null };

export type BurstCliSelection = { effort: string; mode: "effort" | "session" | "global" | "standing"; block?: string };
export type BurstCliOptions = {
  profile?: string; name?: string; repo?: string; dir?: string; in?: string; branch?: string; base?: string;
  replace?: string; move_to?: string; after?: string; from_orchestrator?: boolean; approved?: boolean;
  as?: "writer" | "helper"; agent?: string; model?: string; level?: string; until?: string; shared?: boolean;
  skill?: string[]; without_skill?: string[]; fork?: true | string; parent?: string; holds?: string;
  owns?: string[]; from_last_commit?: boolean; ask_writer?: boolean;
};
type BurstCliCheckParams = BurstCliSelection & { cwd: string; options: BurstCliOptions };
type BurstCliCreateParams = BurstCliCheckParams & {
  requestId: string; task: string; brief?: { source: "file" | "stdin"; text: string }; by?: string;
};

export type TerminalAttachment = WireResult<"terminal.attach">;
export type TerminalAttachParams = WireParams<"terminal.attach">;
export type CallerBurstResolve = WireParams<"burst.caller.resolve">;
export type CallerBurstSelection = WireResult<"burst.caller.resolve">;
export type CallerBurstCheck = WireParams<"burst.caller.check">;
export type CallerBurstCreate = WireParams<"burst.caller.create">;

type Contracts = TerminalOperations & Omit<ProvisioningOperations, "project.inspect"> & FinishOperations & {
  archived: [BoardParams, ArchivedRow[]];
  "upkeep.preview": [UpkeepRequest, UpkeepPreview];
  "upkeep.apply": [UpkeepRequest & { expected?: UpkeepSelection[]; actor?: string | null }, UpkeepResult];
  settings: [BoardParams, SettingRow[]];
  "settings.global": [Record<string, never>, SettingRow[]];
  "project.config": [BoardParams, ProjectConfig];
  "project.inspect": [ProvisioningOperations["project.inspect"][0], WireResult<"project.inspect">];
  "project.folders": [WireParams<"project.folders">, WireResult<"project.folders">];
  notes: [BoardParams, Note[]];
  "settings.set": [SettingTarget & { value: string }, SettingRow[]];
  "settings.patch": [SettingTarget & { fields: Record<string, string> }, SettingRow[]];
  "settings.unset": [SettingTarget, SettingRow[]];
  "project.config.update": [{ effort: string; changes: Record<string, string | null> }, ProjectConfig];
  "prompt.read": [PromptTarget, PromptFile];
  "prompt.write": [PromptTarget & { text: string | null }, PromptFile];
  "notes.append": [{ effort: string; requestId: string; text: string }, Note[]];
  "block.send": [Block & { text: string; binding?: BlockSendBinding }, { status: "delivered" | "timeout" | "unknown"; message: string }];
  "block.sendLocal": [Effort & {
    target: string; text: string; timeout: number; force: boolean; queue: boolean;
    caller?: { block?: string; codexThread?: string; actor?: "app" | "engine" };
  }, { status: "delivered" | "timeout" | "unknown"; message: string }];
  "signal.wait": [Effort & { target: string; until: "idle" | "done" | "ask"; timeout: number }, { text: string; exitCode?: 124 }];
  "signal.ask": [Effort & { block: string; text: string }, { text: string }];
  "signal.done": [Effort & { block: string; text?: string }, { text: string }];
  "caller.resolve": [{ effort?: string; block?: string; session?: string }, (Effort & { block?: string }) | null];
  "checkout.hold": [CheckoutHoldParams, CheckoutHold];
  "checkout.tryHold": [CheckoutHoldParams, { status: "held"; hold: CheckoutHold } | { status: "busy"; taken: string[] }];
  "checkout.release": [CheckoutHoldParams, CheckoutHold];
  "checkout.writer": [Effort & { name: string; checkout: string; path?: string; owns?: string[]; by?: string }, { message: string; warnings: string[] }];
  "checkout.changed": [Effort & { block: string }, { block: string; checkout: string; rows: CheckoutChange[] }];
  "checkout.action": [Effort & {
    action: Exclude<CheckoutCommand["command"], "checkpoint">; path: string; name?: string;
    expected?: { main: string; branch: string | null; head: string | null; parent: string | null; baseCommit: string | null; fork: string | null };
  }, CheckoutResult];
  "checkout.run": [Effort & { request: CheckoutCommand; caller: CheckoutCaller }, CheckoutResult];
  "switch.check": [SwitchRequest, WireResult<"switch.check">];
  "switch.harness": [SwitchRequest, SwitchResult];
  "checkout.holds": [Effort, CheckoutHold[]];
  board: [BoardParams, Board];
  "board.details": [BoardParams & { expanded?: string[] }, WireResult<"board.details">];
  "board.focus": [BoardParams & { block: string }, { ok: true }];
  "board.itemAction": [BoardParams & { block: string; kind: "ask" | "done"; expected: string; reply?: string }, { ok: true }];
  "board.kickoff": [BoardParams & { block: string; ticket: string }, { ok: true }];
  "board.prDetails": [BoardParams & { repo: string; n: number }, BoardPrDetails];
  "board.recordingHistory": [BoardParams, string[][]];
  "portfolio.programs": [Record<string, never>, PortfolioPrograms[]];
  "archived.inventory": [BoardParams, ArchivedInventory];
  "archived.report": [
    BoardParams & { block: string; path: string },
    { path: string; kind: "text"; text: string; truncated: boolean; mtime: string },
  ];
  "operation.lookup": [LookupParams, OperationReceipt | null];
  "burst.check": [Omit<BurstParams, "task" | "requestId">, WireResult<"burst.check">];
  "burst.create": [BurstParams, BurstCreateReceipt];
  "burst.cli.resolve": [{ effort?: string; block?: string; session?: string; check: boolean }, BurstCliSelection];
  "burst.cli.check": [BurstCliCheckParams, WireResult<"burst.cli.check">];
  "burst.cli.create": [BurstCliCreateParams, BurstCreateReceipt];
  "verdict.select": [Effort & { kind: "accept" | "reject"; target: string; text: string }, ReviewSelection];
  "verdict.accept": [VerdictParams, string];
  "verdict.reject": [VerdictParams, string];
  "queue.defer.select": [Effort & { target: string; after: string }, DeferSelection];
  "queue.defer": [Effort & ReviewCaller & { block: string; after: string; preserve?: boolean } & Partial<DeferSelection>, string];
  "queue.list": [Effort & { json?: boolean }, string];
  "kickoff.read": [Effort & { json?: boolean }, string];
  "kickoff.ack": [Effort & ReviewCaller & { text: string; codexThread?: string }, string];
  "queue.start": [QueueSelection, string];
  "queue.cancel": [QueueSelection, string];
  "queue.move": [QueueSelection & { position: number; json?: boolean }, string];
  portfolio: WireContracts["portfolio"];
  "harness.commands": [HarnessBlock, SlashCommand[]];
  "harness.models": [HarnessBlock, BlockModels | null];
  "harness.profileModels": [{ kind: HarnessKind }, HarnessModel[]];
  "harness.catalog": [{ kind: HarnessKind }, HarnessCatalog];
  "block.diff": [BlockDiffParams, BlockDiffResult];
  "archived.screen": [{ block: string }, string | null];
  screen: [{ block: string; bytes?: number }, string];
  poll: [{ effort?: string }, { ok: true }];
  call: [{ method: "session.list" }, { sessions: { session_id: string; label: string }[] }];
};
type OperationContracts = {
  [K in EngineOperation]: K extends keyof Contracts ? Contracts[K] : WireContracts[K];
};
export type EngineParams<K extends EngineOperation> = OperationContracts[K][0];
export type EngineResult<K extends EngineOperation> = OperationContracts[K][1];

/**
 * `busy`: the owner refused the command before starting it, because every slot for its kind of work stayed taken while
 * it waited. Nothing ran, so sending it again is safe.
 */
export const rejections = ["invalid_request", "unsupported_version", "unsupported_operation", "operation_failed", "busy"] as const;
export type EngineErrorCode = typeof rejections[number] | "unavailable_before_dispatch" | "cancelled_before_dispatch"
  | "timeout_after_dispatch" | "disconnected_after_dispatch";

/** The implementation name the supplied Node engine reports in its ping result. */
export const NODE_ENGINE_IMPLEMENTATION = "effort-node";

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  readonly afterDispatch: boolean;
  /** A guarded request must never be translated into a less restrictive operation. */
  readonly noFallback: boolean;
  /**
   * For `unsupported_operation`: the owner's reported `implementation`, `null` when the owner reported none (owners
   * released before the field existed), `undefined` when the refusal did not come from a negotiated owner.
   */
  readonly ownerImplementation: string | null | undefined;
  /** The operation the error concerns, when known. For `unsupported_operation`: the one the owner does not advertise. */
  readonly operation: EngineOperation | "ping" | undefined;
  constructor(code: EngineErrorCode, message: string, options?: ErrorOptions & {
    afterDispatch?: boolean; noFallback?: boolean; ownerImplementation?: string | null; operation?: EngineOperation | "ping";
  }) {
    super(message, options);
    this.name = "EngineError";
    this.code = code;
    this.afterDispatch = options?.afterDispatch ?? (code === "timeout_after_dispatch" || code === "disconnected_after_dispatch");
    this.noFallback = options?.noFallback ?? false;
    this.ownerImplementation = options?.ownerImplementation;
    this.operation = options?.operation;
  }
}

export function canUseLegacyPath(error: unknown): boolean {
  return error instanceof EngineError && !error.afterDispatch && !error.noFallback
    && ["unsupported_operation", "unsupported_version", "unavailable_before_dispatch"].includes(error.code);
}

/**
 * A supplied Node helper may stand in for an operation only when a connected owner refused it before dispatch and that
 * owner is a Node engine: one that names itself `effort-node`, or an older owner released before implementations
 * named themselves. An unreachable owner, an unsupported version or any other implementation never selects a helper.
 */
export function canUseNodeHelper(error: unknown): boolean {
  return error instanceof EngineError && !error.afterDispatch && !error.noFallback && error.code === "unsupported_operation"
    && (error.ownerImplementation === null || error.ownerImplementation === NODE_ENGINE_IMPLEMENTATION);
}
