// The contract between rex-effort's JSON output, the main process and the renderer.
// The engine emits these shapes (snake_case keys are converted nowhere: keys here ARE the JSON keys).
// Change this file first, in its own commit, when a shape changes.

import type { UpkeepAction, UpkeepPreview, UpkeepResult, UpkeepSelection } from "./upkeep.ts";
import type { LeadBinding, LeadBindingResult, ProjectSelection, TerminalLead } from "./projectOpen.ts";
import type { DictationModels, DictationState } from "./dictation.ts";
import type { ReviewAction } from "./reviewActions.ts";
import type { CheckoutIdentity } from "./advancedWorkflow.ts";

/**
 * "local" for this machine, otherwise the name of a connection to another host's Effort (burst.json `hosts`). An effort
 * or block on another host carries that name after its id ("main@studio", shared/hostIds.ts), so a bridge call
 * reaches the host its ids name.
 */
export type Host = string;

/** `rex-effort portfolio --json`: one per effort on the host, then one per live Rex session without an effort config. */
export interface EffortSummary {
  name: string; // what -e takes: the config name, or the session label for a plain session
  session: string; // Rex session label: the display name
  effort: boolean; // false = a plain Rex session (no config); `init` makes it an effort
  host: Host;
  projectKey?: string; // stable host + canonical checkout root; absent when ownership is unknown
  projectName?: string;
  projectLeadGeneration?: number; // newer replacements take precedence over earlier leads
  isProjectLead?: boolean; // only an explicitly created dedicated project lead
  live: boolean; // the Rex session exists
  away?: boolean; // was live when its host stopped being reachable: not known to be gone
  problems: string[]; // from doctor; [] = healthy
  needs_you: number; // actionable inbox items: asks and merge-ready PRs (none while PR status is stale)
  live_bursts: number;
  merge_ready: number;
  last_activity: string | null; // ISO time
  orchestrator: string | null; // block id of the orchestrator; null when the session is not live or has none
  archived: string | null; // ISO time `archive` ended it; null while live or never archived. The sidebar files it under Archived.
  /**
   * Asks, merge-ready PRs and completion reports, for the app's notifications. null: not collected (the session is not live, collect
   * failed, or the portfolio is the one saved before this run); absent from an older CLI.
   */
  inbox?: InboxItem[] | null;
  /** Working or completed orchestrators and bursts from the same collection as inbox.
   * The renderer applies this device's read state. Null or absent means activity is unknown. */
  activity?: ActivityBlock[] | null;
}

export type ActivityBlock = Pick<Block, "id" | "name" | "role" | "profile" | "state" | "since">;

export type Role = "orchestrator" | "agent" | "service" | "shell" | "recorder" | "cockpit";

export interface PR {
  repo: string; // owner/name
  n: number;
  url: string;
  title: string;
  state: "open" | "merged" | "closed";
  draft?: boolean | null; // absent in older payloads and archived PR summaries
  ci: "pass" | "fail" | "pending" | null;
  review: string | null; // e.g. "approved", "changes requested"
  merge_ready: boolean;
  tickets: string[];
  block: string | null; // the block whose chat made it: live, or a closed burst's (its chat read from the archive)
  /**
   * Why it is this effort's: its burst's branch, the orchestrator's branch, or a ticket the effort works on (config
   * `tickets`, its bursts' names). null: one of your PRs in these repos that only names some ticket; never a MERGE item.
   */
  via: "burst" | "orchestrator" | "ticket" | null;
}

const HARNESS_NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex", opencode: "opencode", gemini: "Gemini CLI" };
export const harnessName = (harness: string) => HARNESS_NAMES[harness] ?? harness;

export interface ReopenResult {
  effort: string;
  block: string; // the agent's current Rex block
  session: string;
  agent: string; // its stable id, the first block it ran in
  reopened: boolean;
}

/** `rex-effort accept BLOCK` / `reject BLOCK "what is missing"`: the orchestrator's judgement, recorded. */
export interface Verdict {
  verdict: "accepted" | "rejected";
  text: string; // accept: an optional note; reject: what is missing
  at: string; // ISO time recorded
  done: string | null; // the DONE it judged (its signal time), when there was one
  by: string | null; // block id of whoever recorded it
  round?: number;
  delivery?: "sending" | "not_sent" | "unknown" | "sent";
  /** An acceptance ends when the block gets new work (a send, its next DONE): when that happened. */
  stale_at?: string | null;
}

/** `rex-effort queue --json`, the effort home's `queue`: a burst queued with `burst --after BLOCK`, in queue order. */
export interface QueuedBurst {
  position: number; // 1 first
  name: string; // the block name it starts as
  after: string; // block id it waits for, or the name of a queued burst it follows
  after_name: string;
  status: "queued" | "starting" | "failed";
  error: string | null;
  task: string;
  profile: string | null;
  checkout: string | null; // where it will start: the checkout of the block it waits for
  at: string;
  /** The exact queued entry, present in engine Board snapshots. */
  identity?: string;
}

export interface Block {
  id: string; // Rex block id
  work_round?: number; // The observed round used when applying a verdict or deferring the block.
  reported_done?: boolean; // Current reported completion, independent of whether its Inbox notice is still visible.
  predecessor?: string; // the direct-command block this agent replaced
  /** The agent's stable id, the first Rex block it ran in; set once it has moved (a harness switch or a reopen). */
  agent?: string;
  /** Every Rex block this agent ran in before `id`, oldest first: a route to any of them opens this block. */
  previous?: string[];
  /** The harness conversation recorded for it: a Claude session id or Codex thread id. */
  conversation?: string;
  name: string;
  role: Role;
  /** An unadopted legacy Team Lead with a registered Codex rollout for this block. */
  needsLeadCheck?: boolean;
  state: string; // Rex status: working, idle, blocked, done, exited, …
  folder: string | null; // label prefix when detached
  placed: boolean;
  host: Host;
  cwd: string;
  ports: number[];
  holds: string[];
  now: string; // what it is doing now (screen summary)
  task: string; // burst task, "" for non-bursts
  ticket: string | null;
  prs: PR[];
  // burst fields: null for blocks that were not started by `rex-effort burst`
  parent: string | null; // block id of whoever started it; null = the orchestrator
  profile: string | null;
  until: string | null; // finish mode
  checks: string[];
  unfinished: string | null; // what is left, when it said DONE with checks unmet
  transcript: string | null; // absolute path of the agent's transcript JSONL, when known
  brief: string | null; // a burst's brief file, when it was started with one
  report: string | null; // where a burst's report goes
  branch: string | null; // the branch a burst started on
  /** The checkout it works in (its git top level), and whether it is that checkout's writer or a helper there; absent
   * from an older CLI. A helper may edit but must not commit, switch branch, stash or reset. */
  checkout?: string | null;
  checkout_role?: "writer" | "helper" | null;
  /** The orchestrator's last verdict on its work (`rex-effort accept` / `reject`); absent from an older CLI. */
  verdict?: Verdict | null;
  /** A writer's file area in a shared checkout (`burst --owns`, `rex-effort writer`); absent: the whole checkout. */
  owns?: string[];
  harness: string | null; // the agent harness it runs: its burst's harness kind, else Rex's status: "claude", "codex", "opencode", …; null for a shell
  since: string | null; // ISO time of the block's last activity (Rex's updated_at)
}

/**
 * One working directory of a repository the effort works in: the main checkout, a Git worktree, a jj workspace, or a
 * folder an agent works in that Git does not list. Inferred from Git and the blocks; nothing is configured.
 */
export interface Checkout {
  path: string;
  main: string; // the repository's main checkout
  kind: "main" | "worktree" | "jj" | "folder";
  branch: string | null; // null when detached or unknown (jj, folder)
  head: string | null; // the commit checked out
  base: string | null; // what a burst made it from (a branch or ref); null when Effort did not make it
  base_commit: string | null;
  parent: string | null; // the checkout it was made from, when Effort made it
  made_by: string | null; // the burst that made it
  /** Effort made it (a burst --repo or a fork); false for the main checkout and one made outside Effort. */
  by_effort?: boolean;
  /** Only an older closed burst's folder and branch say this effort made it: no proof, so another effort's claim wins. */
  inferred?: boolean;
  /** A closed burst of this effort made it (its record names the worktree and the branch it is still on). That is
   * history: another effort's live records (a burst, fork, policy, queue, own or pinned checkout) win over it. */
  closed?: boolean;
  /** The fork's name when `rex-effort fork` (or `burst --fork`) made it: what `merge-back` and `abandon` take. */
  fork?: string | null;
  /** The effort's own checkout, made for its orchestrator when the effort started: no burst's name removes it. */
  own?: boolean;
  /** Forks merged back into this checkout's branch with `rex-effort merge-back`, oldest first: list them in its PR. */
  merged_forks?: { name: string; branch: string; into: string; commit: string; at: string; files: number }[];
  writer: string | null; // block name: the orchestrator, or the first block not started as shared
  helpers: string[]; // the other blocks working there
  writers: number; // blocks that may commit there; more than one is a problem
  blocks: string[]; // ids of every block working there
  changes: number | null; // uncommitted paths; null when unknown
  pr: { repo: string; n: number; state: string; url: string } | null; // its branch's open PR, else its latest
  orphan: boolean; // a worktree of this effort with no block in any Rex session, no PR, and no other effort's claim
  /** Another effort whose records name it, or another Rex session whose block works in it: never this effort's to remove. */
  elsewhere?: { effort: string; what: string };
  missing: boolean; // the folder is gone
  queued?: string[]; // names of the bursts queued to start here (`burst --after`); absent from an older CLI
  /** Checkout policy (absent from an older CLI): each writer's file area by block name; [] is the whole checkout. */
  areas?: Record<string, string[]>;
  overlap?: boolean; // writers whose areas overlap: two blocks may commit the same file
  /** Uncommitted files two blocks changed, as far as rex-effort saw (harness edits, the engine's timeline). */
  collisions?: { path: string; blocks: string[] }[];
  /** Files a block with an area changed outside it. */
  outside?: { path: string; block: string; owns: string[] }[];
}

export interface InboxItem {
  id: string;
  kind: "ask" | "done" | "merge";
  at?: string; // recorded completion time, when supplied by the engine
  generation?: string; // screen completion identity, question signal/activity time, or merge-ready PR head/update time
  block: string | null; // block id
  title: string;
  text: string;
  /** merge: the PR's head commit, so a new head notifies again (notifications.logic). */
  head?: string;
  /** merge: set only while PR status can't be refreshed; when it was last confirmed ready (null: never). Not actionable then. */
  confirmed_at?: string | null;
  /** done: the block's earlier verdict, when it says DONE again after one (what was missing then). */
  verdict?: Verdict;
  /** ask: a prompt the harness shows in its terminal (Codex's "Hooks need review"): its choices, answered by keys. */
  prompt?: TerminalPrompt;
}

/** A prompt a harness shows in its terminal that Rex only sees as "blocked": what it asks, and the keys of each choice. */
export interface TerminalPrompt {
  kind: "codex-hooks";
  text: string;
  /** trust: the choice trusts code to run outside the sandbox; the app asks before pressing it. */
  choices: { label: string; keys: TerminalKey[]; trust?: boolean }[];
}

export interface Ticket {
  /** Linear project ID and team key, when discovered through a project mapping. */
  project?: string;
  team?: string;
  /** Nonexclusive folder suggestions from prefix matches; an empty list does not exclude a ticket. */
  context_folders?: string[];
  id: string;
  title: string;
  state: string;
  parent: string | null;
  prs: string[]; // PR urls
}

export type WorkSource = "ready" | "unconfigured" | "disconnected" | "loading" | "unavailable" | "stale";

/** A revision belongs to this host's service run and this effort's Board stream. */
export interface BoardRevision {
  host: Host;
  epoch: string;
  sequence: number;
  observedAt: string;
}

/** `rex-effort -e NAME board --json`: everything the effort home shows. */
export interface EffortHome {
  name: string;
  session: string;
  host: Host;
  orchestrator: string | null; // block id
  leadProject?: string; // dedicated lead owner, available independently of portfolio discovery
  blocks: Block[];
  inbox: InboxItem[];
  prs: PR[];
  /** Every checkout of the repositories the effort works in (`rex-effort checkouts --json`); absent from an older CLI. */
  checkouts?: Checkout[];
  /** Bursts queued with `burst --after`, in order; absent from an older CLI. */
  queue?: QueuedBurst[];
  tickets: Ticket[];
  workSources?: { github: WorkSource; linear: WorkSource };
  at: string; // ISO time collected
  revision?: BoardRevision; // present on a persistent service snapshot
  /** How the engine types a signal into the orchestrator (burst.json texts.notice_done / notice_ask, with {name} and
   * {what}): the chat shows that line as the signal's card; absent for a closed effort. */
  notices?: { done: string; ask: string };
  /** When the PR data was asked of GitHub (ISO; serve polls it, so it can be up to pr_poll_seconds old); null: never. */
  prs_at?: string | null;
  /** Who acts for the effort (nudges, notifies, proofs, auto-detach): rex-effort serve, a Board, or nobody (null). */
  engine?: "serve" | "board" | null;
  /** The effort's last actions, oldest first (its action log, README: Action log); absent from an older CLI. */
  actions?: EffortAction[];
}

/**
 * `rex-effort -e NAME archived --json`: a block rex-effort closed (retire, sweep, close), newest first. Its chat stays
 * readable: `transcript` (an agent's) or `screen` (the scrollback saved when it closed).
 */
export interface ArchivedBlock {
  id: string; // the Rex block id it had
  predecessor?: string;
  parent?: string | null; // block id of the burst that started it; null or absent = the orchestrator
  name: string;
  role: Role;
  profile: string | null; // burst profile; null for blocks not started by `burst`
  task: string;
  cwd: string;
  transcript: string | null; // absolute path of the agent's transcript JSONL
  kind?: string | null; // the harness whose format the transcript is in ("codex"); absent or null: Claude Code's
  screen: string | null; // absolute path of the saved scrollback
  report: string | null; // the burst's report, when it was written
  prs: Array<Pick<PR, "repo" | "n" | "url" | "state">>;
  branch: string | null; // the burst's branch: its PRs link back here after the block is gone
  closed_at: string; // ISO time
}

/** `diff`: what a block changed, for the chat's Changes tab. */
export interface BlockDiff {
  /**
   * "checkout": its folder's branch against the merge-base with the default branch's remote, plus uncommitted and
   * untracked files. "jj": the last recorded @ patch in an opted-in workspace. "pr": a closed block whose worktree is gone, its PR's diff. null: nothing to show (`note` says why).
   */
  jj?: { projectKey: string; enabled: boolean; colocated: boolean };
  /** Git's actual comparison, including the no-commit case. */
  comparison?: string;
  source: "checkout" | "jj" | "pr" | null;
  base: string | null; // "origin/main", or the PR's url
  branch: string | null;
  files: DiffFile[];
  note: string | null; // why there is nothing, or what was left out for size
}

export interface DiffFile {
  path: string;
  old_path: string | null; // what it was renamed from
  status: "added" | "deleted" | "modified" | "renamed";
  additions: number; // the whole file's, also when its patch is cut
  deletions: number;
  binary: boolean;
  patch: string; // this file's unified diff; "" for a binary file or one left out
  truncated: boolean; // hunks left out for size
}

/** A transcript line, parsed by the main process. Anything unknown becomes role "raw"; "output" is a local command's (/context). */
export interface ChatMessage {
  id: string;
  /** thinking: the model's own summary of its reasoning between tool calls (what the terminal marks "summary"). */
  role: "user" | "assistant" | "tool" | "system" | "raw" | "output" | "thinking";
  text: string;
  /**
   * done: when its result came (the result line's time); absent while it runs. actions: the effort's recorded actions
   * whose time falls in its run, attached by the chat (placeActions), never read from its output.
   */
  tool?: { name: string; input: string; output?: string; done?: string | null; actions?: EffortAction[]; images?: ToolImage[] };
  at: string | null;
  /**
   * A user turn that Effort or another block typed into this block, as the effort's sent ledger records it
   * (adapters/sentLedger.ts). Absent: the person typed it.
   */
  sender?: MessageSender;
}

/** Who typed a user turn, when it was not the person: Effort itself (why), or another block's `rex-effort send`. */
export type MessageSender =
  | { kind: "effort"; purpose: SentPurpose }
  | { kind: "block"; effort: string; block: string; name?: string };
/** kickoff: a launch's first message or a ticket kickoff; handoff: a harness switch's first message. */
export type SentPurpose = "kickoff" | "handoff" | "nudge" | "notice" | "review";

/** Proof of the history files and the prefix already read from the current file. */
export interface TranscriptContinuity {
  history: string;
  offset: number;
  digest: string;
}

/**
 * What the renderer asks of a chat: nothing (its tail), what changed since `rev` of the read `log`, or the messages
 * before index `before`. If a parsed log was evicted, the held range can be restored when its source still matches.
 */
export interface TranscriptQuery {
  log?: string;
  rev?: number;
  before?: number;
  start?: number; // first row held by a client that can restore its window
  continuity?: TranscriptContinuity;
  limit?: number; // messages for a tail or an earlier page; default TRANSCRIPT_PAGE
}

/** Messages a tail or an earlier page carries. */
export const TRANSCRIPT_PAGE = 100;

/**
 * Part of a chat. `messages` are `start`, `start + 1`, … of `total`; `changed` are earlier messages that changed
 * (a tool call that got its result), by index. A delta (rev asked) starts where the asker's messages ended; a tail or a
 * page replaces nothing the asker holds outside it.
 */
export interface TranscriptSlice {
  binding?: { block: string; session: string; kind: string }; // current readable native log, even if empty
  log: string; // this read of the file: another one means start over
  rev: number; // pass back as `rev` for the next delta
  total: number;
  start: number;
  messages: ChatMessage[];
  changed: Array<[number, ChatMessage]>;
  continuity?: TranscriptContinuity;
  restored?: true; // snapshot of the held range after rebuilding an evicted parser
}

/**
 * An image a tool result carries (a Read of a .png, an MCP screenshot): a reference only. Its bytes stay in the
 * transcript until the row is opened, then come from Bridge.toolImage(block, tool, index).
 */
export interface ToolImage {
  tool: string; // the tool_use id whose result holds it
  index: number; // its place among the result's content blocks
  media: string; // image/png, image/jpeg, image/gif, image/webp
  bytes: number; // decoded size
}

/** A slash command the block's harness takes, for the composer's menu. name is without the slash. */
export interface SlashCommand {
  name: string; // "compact", "effort-review", "re:effort-status"
  description: string;
  source: "built-in" | "personal" | "project" | "plugin";
  /** How it is typed: "/" (the default), or "$" for a Codex skill ($name). */
  sigil?: "$";
}

/** A model the composer's picker offers: id is what `/model` takes, label what the harness calls it. */
export interface HarnessModel {
  id: string; // "opus", "claude-haiku-4-5", "gpt-test-small"
  label: string; // "Opus 4.1"
  description: string;
}

/** The harness kinds the app reads chat, commands and models from (mac-app/src/main/harness/). */
export type HarnessKind = "claude" | "codex" | "opencode";

/** A configured harness that can start a different kind of agent with one of its listed models. */
export interface SwitchTarget {
  agent: string;
  kind: HarnessKind;
  models: readonly HarnessModel[];
  efforts: readonly string[]; // the levels it lists with no model chosen ([] = none)
}

/** A chat block's models and what it runs now, for the composer's model picker. */
export interface BlockModels {
  harness: HarnessKind;
  models: HarnessModel[];
  efforts: string[]; // the levels `/effort` takes; [] = none settable from the line
  /** The line an effort pick sends ({effort}; {model}: the model it runs now). Absent: `/effort {effort}`. */
  effortLine?: string;
  fast: boolean; // has a Standard / Fast toggle (`/fast on|off`)
  /** From the transcript (its last /model, /effort, /fast or assistant turn), else the command line, else settings. */
  current: { model: string | null; effort: string | null; fast: boolean | null }; // model: a label, as models[].label
  /** How the app talks to the block now (absent: typed, as for Claude Code). The UI reads this, never the kind. */
  channel?: Channel;
}

/**
 * What a block's chat goes through. send "server": the composer's send is a turn over the harness's own server (Codex's
 * app-server daemon, its TUI a client of it), not typing; "typed": text and Enter into the terminal. steer: a send while
 * it works joins the running turn. approvals: its approval questions come as chat cards. live: its text streams in.
 */
/** An approval question a block's harness asks now (Codex: a command to run, or a file change), answerable from the chat. */
export interface Approval {
  id: number | string; // the harness's request id: what `approve` answers
  kind: "command" | "file";
  command: string | null;
  cwd: string | null;
  reason: string | null;
  files: string[]; // a file change's paths, when the harness said them
  at: string | null;
}

/** What a block asks and writes now, over its harness's server (Channel approvals / live): never history. */
export interface BlockLive {
  approvals: Approval[];
  text: string | null; // its message so far, while it writes it; the transcript row replaces it
}

/**
 * A block's current harness session, from what the harness itself recorded (its transcript, its subagent records).
 * Every value it did not record is null, never 0.
 */
export interface BlockSession {
  harness: HarnessKind;
  session: string | null; // the harness's session or thread id
  model: string | null; // as the harness names it, from its last turn
  updatedAt: string | null; // the last line read
  /**
   * Tokens this session spent, as the harness counts them: each row its own label (Claude's cache reads, Codex's cached
   * input); part: a share of value the harness counts inside it (Codex's cached input, its reasoning output).
   */
  tokens: { label: string; value: number; part?: { label: string; value: number } }[];
  /** What the model holds now: its last turn's input. window: the model's context window, when the harness said it. */
  context: { used: number; window: number | null; at: string | null } | null;
  compactions: { at: string | null; trigger: string | null; before: number | null; after: number | null }[];
  /**
   * The account's usage limits as the harness last reported them. They are the account's, shared with every session
   * of that harness on it: `at` is when they were reported, `source` the session that reported them. null: the harness
   * records none where the app can read them (note says so).
   */
  limits: {
    plan: string | null;
    at: string | null;
    source: string | null;
    windows: { label: string; usedPercent: number; resetsAt: string | null }[];
    credits: string | null; // a credit balance, when there is one
    reached: string | null; // which limit it reports reached, if any
  } | null;
  /** A limit the harness said it hit (Claude Code's rate-limit message, with its reset time), until a turn runs again. */
  limitNote: { text: string; at: string | null } | null;
  /** Agents this session started (Claude Code's Agent tool, Codex's spawn_agent), as their records report them. */
  subagents: {
    id: string;
    name: string;
    type: string | null; // the agent type it was started as
    model: string | null;
    state: "running" | "completed" | "interrupted" | "unknown";
    background: boolean | null;
    startedAt: string | null;
    updatedAt: string | null;
  }[];
}

export interface Channel {
  send: "server" | "typed";
  steer: boolean;
  approvals: boolean;
  live: boolean;
}

/** A file as `readFile` answers it. An image (a document's <img>) comes as a data URL in `text`. */
export interface FileText {
  path: string; // the real path, symlinks resolved
  kind: "text" | "image";
  text: string;
  truncated: boolean; // longer than 1 MiB: text is its start
  mtime: string; // ISO time
}

/** `rex-effort -e NAME settings --json`: one row per setting as the effort resolves it. */
export interface SettingRow {
  area: string; // "Effort", "Profile <name>", "Texts", …
  key: string; // as `rex-effort config set` takes it, e.g. "burst.profiles.ui.harness"
  value: unknown;
  source: "project" | "effort" | "global" | "built-in" | ""; // "" = a problem with no value
  problem: string; // "" = fine
}

/** hosts: a connection to another host opened, closed or was edited (with portfolio: its rows changed with it). */
export type Change = {
  effort?: string; block?: string; host?: Host; portfolio?: boolean; setup?: boolean; dictation?: boolean; hosts?: boolean;
  /** On reconnect, whether this host's bridge predates Board revisions. */
  legacyBoards?: boolean;
  /** Settings or a project's setup were saved on this host, by any client: views showing them read them again. */
  config?: boolean;
};
export type BridgeEvent = Change | { patch: Patch };

/** A change naming nothing asks every visible view to refetch. */
export const everything = (change: Change) =>
  !change.effort && !change.block && !change.portfolio && !change.dictation && !change.config;
/** Settings and project setup were saved: views of them read again, whichever client saved. Rex events do not count. */
export const configChanged = (change: Change) => change.config === true;

/** What preload exposes as `window.rexEffort`. Absent in a plain browser: the renderer then uses fixtures. */
export interface Found {
  path: string | null;
  version: string | null;
}

export interface Bridge extends EffortActions {
  /**
   * "scoped": configSet, configPatch and configUnset take only the keys of the scoped settings policy
   * (shared/settingsPolicy.ts), as `rex-effort serve --http` does for a browser; the rest change on the host. Absent: the
   * client writes every key (the desktop app falls back to the local editor operations). See lib/settingWrites.ts.
   */
  readonly settingsWrites?: "scoped";
  /**
   * Methods this client's bridge answers for its own host only, never for a connection's (its /bridge/info
   * `localOnly`; `rex-effort serve --http` lists them). Absent: any method that takes a host can name a connection.
   */
  readonly localOnly?: readonly string[];
  openSetupTerminal?(id: string): Promise<void>;
  /** host: another host's setup, for Settings → Connections; its own by default. */
  setupStatus(explicit?: boolean, host?: Host): Promise<import("./setup").SetupSnapshot>;
  saveLinearKey?(key: string): Promise<void>;
  removeLinearKey?(): Promise<void>;
  /**
   * portfolio and board answer the main process's last value at once and refresh it in the background. null (HTTP
   * bridge only): nothing loaded yet; a change event follows when it lands.
   */
  portfolio(): Promise<EffortSummary[] | null>;
  board(effort: string): Promise<EffortHome | null>;
  transcript?(blockId: string): Promise<ChatMessage[]>;
  /** Part of a block's chat (TranscriptSlice): its tail, what changed since the asker's last slice, or earlier messages. */
  transcriptSlice(blockId: string, q: TranscriptQuery): Promise<TranscriptSlice>;
  /** A tool result's image (ToolImage) as a data URL, read out of the block's transcript, live or archived. */
  toolImage?(blockId: string, tool: string, index: number): Promise<string>;
  send(effort: string, blockId: string, text: string, binding?: LeadBinding | TerminalLead): Promise<void>;
  /**
   * Saves a file attached in the block chat under the effort's state dir (`uploads/<block>/<time>-<name>`) and answers
   * its absolute path. Refuses files over MAX_UPLOAD_BYTES (shared/attachments.ts); never overwrites.
   */
  upload?(effort: string, blockId: string, name: string, base64: string): Promise<string>;
  /** An uploaded image (a path `upload` answered) as a data URL; refuses any other path. */
  file?(path: string): Promise<string>;
  openInRex?(blockId: string): Promise<void>;
  /**
   * For each path a block's chat names (absolute, `~/…`, or relative to the block's cwd): the real path when it is a
   * text file `readFile` would answer, else null. At most 200. Optional: an older HTTP bridge lacks it.
   */
  findFiles?(effort: string, blockId: string, paths: string[]): Promise<(string | null)[]>;
  /**
   * A file a block's chat links to, for the file viewer: only inside the block's cwd or its git checkout, the effort's
   * state dir or ~/.rex-effort/prompts (symlinks resolved), never a likely secret (.env*, keys, credentials*, .ssh,
   * .aws, .gnupg, .git). Text is cut at 1 MiB. Optional: an older HTTP bridge lacks it.
   */
  readFile?(effort: string, blockId: string, path: string): Promise<FileText>;
  /**
   * The slash commands the block's harness takes ([] for a shell). harness: the board's (Block.harness), over the
   * guess from its process. Optional: an older HTTP bridge lacks it.
   */
  commands?(blockId: string, harness?: string | null): Promise<SlashCommand[]>;
  /**
   * The block's screen as text (`rex capture --trim --unwrap`), its last lines; an archived block's saved scrollback.
   * Optional: an older HTTP bridge lacks it.
   */
  capture?(blockId: string): Promise<string>;
  /** The block's models, levels and current choice; null for a block that runs no known harness (a shell). harness: as commands. */
  models?(blockId: string, harness?: string | null): Promise<BlockModels | null>;
  switchTargets?(effort: string, blockId: string): Promise<SwitchTarget[]>;
  /** without: skill names this switch leaves out, this once (the profile and the block's record keep them). */
  switchHarness?(effort: string, blockId: string, agent: string, model: string, without?: string[]): Promise<string>;
  /** `switch --check`: what the switch would run with and which launched skills the target harness cannot use. */
  switchCheck?(effort: string, blockId: string, agent: string, model: string): Promise<SkillCheck>;
  /** The model catalog for a profile editor, independent of running blocks. */
  profileModels?(kind: HarnessKind, host?: Host): Promise<HarnessModel[]>;
  /** The ready harnesses a new effort's orchestrator can run, one per kind, with their models (no effort's settings). */
  newTargets?(host?: Host): Promise<SwitchTarget[]>;
  /** The model favourites, "kind/model id" (burst.json model_favorites: the same on every device). */
  favorites?(): Promise<string[]>;
  /** Stars (on) or unstars one; the list after it. */
  favorite?(kind: string, model: string, on: boolean): Promise<string[]>;
  /**
   * Presses one key in the block (`rex send-key`), for a picker or prompt the harness shows in its terminal (/model, a
   * permission question). Only TERMINAL_KEYS are taken.
   */
  key?(effort: string, blockId: string, key: TerminalKey): Promise<void>;
  /**
   * Answers a prompt the block's terminal shows (a TerminalPrompt) with the choice of that label. The bridge reads the
   * screen again and presses the keys only while the same kind of prompt is still on it, and only that prompt's keys.
   */
  answerPrompt?(effort: string, blockId: string, kind: string, label: string): Promise<void>;
  /** What the block asks (approvals) and writes (streamed text) now, over its harness's server. Optional: older bridges. */
  live?(blockId: string): Promise<BlockLive>;
  /** The block's current harness session: tokens, context, limits, subagents. null: it records none (a shell, opencode). */
  session?(blockId: string): Promise<BlockSession | null>;
  /** Answers one of the block's open approval questions: accept, acceptForSession or decline. */
  approve?(effort: string, blockId: string, id: number | string, decision: string): Promise<void>;
  /**
   * Runs a shell command in a new block of the session `fromBlockId` is in, in `cwd`, then leaves an interactive shell
   * there for follow-ups; answers the new block's id. Optional: an older HTTP bridge lacks it.
   */
  run?(effort: string, fromBlockId: string, cwd: string, command: string): Promise<string>;
  /**
   * What the block changed (BlockDiff), read with read-only git in the block's own folder as collected (or its PR, for
   * a closed block whose worktree is gone). Optional: an older HTTP bridge lacks it.
   */
  diff?(effort: string, blockId: string, recorded?: boolean): Promise<BlockDiff>;
  /** Optional until the main process runs `settings --json`; the renderer falls back to fixtures. */
  settings?(effort: string, global?: boolean): Promise<SettingRow[]>;
  /** `rex-effort -e SESSION init`: makes a plain Rex session an effort. Optional: fixtures have no sessions to init. */
  init?(session: string): Promise<void>;
  /**
   * Fires on any Rex event or transcript append, and when a fresh portfolio or board lands after a cached one was
   * answered (portfolio: true for the former); the renderer refetches what it shows.
   */
  onChange(cb: (change: Change) => void): () => void;
  /**
   * `rex-effort serve`'s model changed (README, "serve"): the renderer's one store applies each Patch as it comes.
   * Optional: fixtures and an older bridge have none, and boards reload on onChange alone.
   */
  onPatch?(cb: (p: Patch) => void): () => void;
  /** Ask GitHub now (serve's `poll`), for one effort or all: on window focus and after a merge. */
  poll?(effort?: string): Promise<void>;
  /**
   * Speech to text on this Mac (README, "Dictation"): pcm is base64 of 16 kHz mono 16-bit little-endian PCM, 0.3 to
   * 30 s. The glossary comes from the effort (and blockId's files when given). Optional: an older bridge lacks it.
   */
  dictate?(effort: string, blockId: string | null, pcm: string): Promise<{ text: string }>;
  /** The speech model's state, for the mic button; start: begin its download when it is missing. */
  dictation?(start?: boolean): Promise<DictationState>;
  /** Global dictation selection and available Ollama models. An optional choice saves the preference. */
  dictationModels?(select?: string): Promise<DictationModels>;
}

/** One change to serve's model, as it pushes it (README, "serve"). */
export type BoardPatch = (
  | { effort: string; block: string; fields: Partial<Block> }
  | { effort: string; prs: PR[] }
  | { effort: string; fields: Partial<EffortHome> }
  | { effort: string; home: EffortHome }
) & { revision?: BoardRevision };
export type Patch = BoardPatch | { summary: EffortSummary; boardRevision?: BoardRevision };

/** An EffortHome with `p` applied; null when p is for a block it does not have (it is stale: load it again). */
export function patchHome(home: EffortHome, p: Patch): EffortHome | null {
  if (!("effort" in p) || p.effort !== home.name) return home;
  if ("home" in p) return p.home;
  if ("prs" in p) return { ...home, prs: p.prs };
  if (!("block" in p)) return { ...home, ...p.fields };
  if (!home.blocks.some((b) => b.id === p.block)) return null;
  return { ...home, blocks: home.blocks.map((b) => (b.id === p.block ? { ...b, ...p.fields } : b)) };
}

/** The portfolio with a {summary} patch applied: that effort's row replaced, or added at the end. */
export function patchSummaries(list: EffortSummary[], s: EffortSummary): EffortSummary[] {
  const i = list.findIndex((e) => e.name === s.name);
  return i < 0 ? [...list, s] : list.map((e, j) => (j === i ? s : e));
}

/** Durable project settings in the global Effort home, never in a checkout. */
export interface ProjectFolder {
  path: string;
  repo?: string;
  /** Nonexclusive Linear team/ticket context; never an ownership filter. */
  prefixes?: string[];
}
export interface ProjectConfig {
  jj_enabled?: boolean;
  key: string;
  host: string;
  root: string;
  name: string;
  folders: ProjectFolder[];
  /** Saved project overrides plus compatible legacy member overrides; profiles() returns final resolved values. */
  burst: { default?: string; profiles?: Record<string, Record<string, unknown>> };
  linear_projects: { id: string; name?: string }[];
  conflicts: { key: string; efforts: string[] }[];
  /**
   * Which saved name, folders and Linear projects this is. Sent back with a Project setup save so the engine refuses a
   * form loaded before another save. Absent from engines before EFT-290.
   */
  setup_revision?: string;
  /** What a new checkout gets: `copy` globs (ignored files such as .env) from the checkout it is made from, then `setup` run in it. */
  bootstrap?: { copy?: string[]; setup?: string };
}

/** `rex-effort -e NAME profiles --json`: the burst profiles as this effort resolves them (built-in < global < effort). */
export interface Profile {
  name: string;
  default: boolean; // the effort's default profile
  agent: string; // harness name (burst.json `agents`) or a raw command
  kind: string | null; // the harness's kind ("claude", "codex", "opencode"); null for a raw command or a harness without one
  command: string; // the resolved command line, for display
  model_warning?: string; // the CLI will substitute or ignore the configured model
  model: string | null;
  effort: string | null; // the harness's effort level
  until: string; // finish mode
  place: "worktree" | "dir";
  dir: string | null;
  shared: boolean;
  readonly?: boolean; // `done` is refused while it has changed its checkout
  skills: string[];
  prompt: string | null; // the prompt file's name (ui.md) or path; its text: EffortActions.prompt
  /** Where each field's value comes from; fields not listed are built-in. */
  source: Record<string, "project" | "effort" | "global" | "built-in">;
}

/** `rex-effort -e NAME prompt FILE --json`: a profile's prompt file. */
export interface PromptFile {
  name: string;
  path: string; // the file a burst reads; when missing, where --set writes it
  text: string; // "" when there is no file yet
  source: "global" | "built-in"; // the user's copy (or an explicit path), or the starter's
  builtin: boolean; // the starter has one of this name: removing the user's copy goes back to it
}

/** What `rex-effort burst` takes. Neither repo nor dir: the profile's place in the orchestrator's checkout. */
export interface BurstRequest {
  requestId?: string; // generated by the initiating client for an individual submission
  profile?: string; // default: the effort's default profile
  task: string; // the prompt; a ticket id alone uses the ticket's text
  repo?: string;
  dir?: string;
  base?: string;
  name?: string;
  parent?: string; // block id; default none (the orchestrator)
  after?: string; // a block id or queued burst name; uses its checkout after acceptance
  skills?: string[]; // run-only: skills added on top of the profile's (names or paths); the profile is not changed
  without?: string[]; // run-only: the profile's skills (by name) left out; the profile is not changed
}

/** The host's confirmed result for one burst submission. A queue identity can outlive its display name. */
export type BurstCreateResult = {
  phase: "started";
  requestId: string;
  effort: string;
  name: string;
  block: string;
  label: string;
  harness: "settled" | "waiting";
} | {
  phase: "queued" | "starting";
  requestId: string;
  effort: string;
  name: string;
  queueId: string;
  after: string;
  afterName: string;
};

/** A first burst request can be in flight or require investigation before the host can confirm its outcome. */
export type BurstCreateReceipt = BurstCreateResult | {
  phase: "in_progress" | "failed" | "uncertain";
  requestId: string;
  effort: string;
  block?: string;
  message: string;
};

export interface OperationReceipt {
  operation: "burst.create";
  host: string;
  createdAt: string;
  updatedAt: string;
  /** A checkout identifies the selected destination. Its presence does not establish ownership or a successful launch. */
  resources?: { session?: string; block?: string; checkout?: string; queue?: string; thread?: string };
  evidence?: { rexBlock: "present" | "absent" | "unavailable" };
  result: BurstCreateReceipt;
}

/** One skill as `burst --check` / `switch --check` judge it for the harness the run would use. */
export interface SkillStatus {
  name: string; // its folder's name, as the agent sees it
  spec: string; // as the profile or the run named it
  path: string; // its real path: the skill's identity
  source: string; // the folder of skills it was found in
  scope: "rex-effort" | "repo" | "user" | "config" | "path" | "system";
  delivery: "plugin" | "native" | null; // plugin: rex-effort hands it over (--plugin-dir); native: the harness finds it; null: unavailable
  seen: string | null; // native: where the harness finds it (maybe under another link name)
  available: boolean;
  reason: string; // why not, and the choices; "" when available
  others: string[]; // other skills with the same name that were not picked
}

/** A skill the run could add: one the harness would find itself, or one rex-effort can hand a harness that takes skills. */
export interface SkillOffer {
  name: string;
  path: string;
  source: string;
  scope: SkillStatus["scope"];
  delivery: "plugin" | "native";
}

/** `rex-effort burst --check` / `switch --check`: nothing is started. */
export interface SkillCheck {
  checkout?: string | null;
  agent: string;
  kind: string | null;
  model: string | null;
  model_source: "override" | "profile" | "default";
  skills: SkillStatus[];
  unavailable: string[]; // names of skills the harness cannot use: the run is refused unless they are left out
  discoverable: SkillOffer[];
  from?: "launch" | "profile" | "none"; // switch: the block's launched skills, or (an old block) its profile's current ones
  layout?: BurstLayout | null; // burst --check: where it would work under the Checkout policy
  pr_without_remote?: boolean; // burst --check: the profile finishes on a PR, but the checkout has no GitHub origin
}

/** `burst --check`: the checkout a burst would work in, its part there, and whether the Checkout policy refuses it. */
export interface BurstLayout {
  policy?: "automatic" | "ask" | "manual";
  checkout?: string; // a new worktree's path before it exists
  new?: boolean;
  role?: "writer" | "helper";
  branch?: string | null;
  base?: string | null;
  base_commit?: string | null;
  others?: string[]; // blocks already working there
  pinned?: boolean;
  approved?: boolean;
  refused: string | null; // the reason and what is allowed, or null
  error?: string;
}

/** `rex-effort -e NAME handoff --json`: what an orchestrator needs after losing context, as markdown. */
export interface Handoff {
  text: string; // markdown; "" when an archived effort never wrote one
  at: string | null; // ISO time it was written; null with none
  final: boolean; // the effort's session is gone (archived): this is the last handoff it wrote, not a fresh one
}

/**
 * The longest effort note, in characters. Notes end every handoff, so the orchestrator reads them all again after each
 * compaction: the engine's note command refuses a longer one from any client (EFT-330).
 */
export const NOTE_MAX = 4000;
/** Why `text` cannot be a note, or "" when it can. */
export const noteProblem = (text: unknown): string =>
  typeof text !== "string" || !text.trim() || text.length > NOTE_MAX || text.includes("\0")
    ? `note: some text, ${NOTE_MAX} characters at most` : "";

/** `rex-effort -e NAME note --json`: the effort's notes, newest first. They end every handoff. */
export interface Note {
  n: number; // what `note --clear N` takes
  at: string | null; // "YYYY-MM-DD HH:MM", local time; null for a note written without one
  text: string;
}

/** What `rex-effort new` takes: a new Rex session with an Orchestrator window and a Board, and its effort config. */
export interface NewEffortRequest {
  name: string; // the session label: a letter or digit, then letters, digits, spaces, _ . - (NEW_EFFORT_NAME); not an existing effort or session
  dir: string; // absolute path of an existing directory: where the orchestrator starts
  agent?: string; // a ready harness (newTargets) that runs the orchestrator; default claude
  model?: string; // one of its listed models; default the harness's own
  effort?: string; // one of its listed levels
}

/** `rex-effort new --json`: the effort made. */
export interface NewEffort {
  terminalOnly?: boolean;
  disposition?: "created" | "reused";
  host?: Host;
  orchestrator?: string | null; // first-click lead chat; absent/null until the session is visible
  name: string; // the config name: what -e and the dashboard's route take
  session: string; // the Rex session label
  path: string; // its config file
}

/** A plain session label `rex-effort new` takes. */
export const NEW_EFFORT_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;
/** NEW_EFFORT_NAME in words, for the form, the CLI and the desktop app. */
export const NEW_EFFORT_RULE = "Starts with a letter or digit, then letters, digits, spaces, _ . - (no slash), 64 at most.";

/** The longest burst name: it is the block's label, and its branch and worktree are named from it. */
export const BURST_NAME_MAX = 64;

/**
 * The branch (and worktree suffix) a burst name gets: lower-case ASCII letters and digits, accents dropped (ü → u),
 * every other run one "-". "" when nothing is left, as for "🚀".
 */
export function burstSlug(name: string): string {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/**
 * What makes two effort names the same effort: its config file, state folder and own branch are named from the name,
 * and a Mac disk does not tell case apart, so names that differ only in case, spaces or punctuation ("qa-s3-a",
 * "QA-S3-A", "qa-s3 a") are one effort. The burst slug, or the name lower-cased when nothing is left of it.
 */
export function effortKey(name: string): string {
  return burstSlug(name) || name.toLowerCase();
}

/** Why `name` can't name a burst, before the engine is asked (it checks again); null when it can. */
export function burstNameProblem(name: string): string | null {
  if (name.length > BURST_NAME_MAX) return `${BURST_NAME_MAX} characters at most.`;
  if (name.includes("/")) return "No slash: it separates folders.";
  if (!burstSlug(name)) return "Needs a letter or digit (A-Z, 0-9): its branch is named from them.";
  return null;
}

/** Session-level actions and setup. Optional until the main process has them; the renderer then uses fixtures. */
export interface EffortActions {
  reviewAction?(effort: string, action: ReviewAction): Promise<string>;
  projectConfig?(effort: string, host?: Host): Promise<ProjectConfig>;
  /**
   * Dotted config keys; JSON/plain string values, null removes an override. Atomic and project scoped. setupRevision is
   * the setup_revision the form loaded: the engine refuses the save if the stored setup has changed since.
   */
  projectConfigUpdate?(
    effort: string, changes: Record<string, string | null>, host?: Host, setupRevision?: string,
  ): Promise<ProjectConfig>;
  profiles?(effort: string): Promise<Profile[]>;
  /** `rex-effort -e EFFORT config set KEY VALUE` (global: `--global`, every effort). value is JSON or a plain string. */
  configPatch?(effort: string, key: string, fields: Record<string, string>, global: boolean): Promise<void>;
  configSet?(effort: string, key: string, value: string, global?: boolean): Promise<void>;
  configUnset?(effort: string, key: string, global?: boolean): Promise<void>;
  /** A profile's prompt file; promptSet writes the user's copy, text null removes it (back to the built-in). */
  prompt?(effort: string, name: string): Promise<PromptFile>;
  promptSet?(effort: string, name: string, text: string | null): Promise<void>;
  /** Each command's path on the app's PATH (null: not found) and the first line of its `--version` (null: it failed or
   * did not answer in time): an agent harness's status. */
  which?(commands: string[], host?: Host): Promise<Record<string, Found>>;
  /** Starts a burst; resolves to "folder/name block-id" as the CLI prints it. */
  operationLookup?(effort: string, requestId: string): Promise<OperationReceipt | null>;
  burst?(effort: string, req: BurstRequest): Promise<BurstCreateReceipt | string>;
  /** `burst --check`: the harness, model and skills the burst would start with, judged; starts nothing. */
  burstCheck?(effort: string, req: Omit<BurstRequest, "task">): Promise<SkillCheck>;
  /** dry = what would be done. */
  /** skip: block names, worktree paths and burst names (as the dry run's lines give them) to leave alone. */
  upkeepPreview?(effort: string, action: UpkeepAction, skip?: string[]): Promise<UpkeepPreview>;
  upkeepApply?(effort: string, action: UpkeepAction, expected: UpkeepSelection[], skip?: string[]): Promise<UpkeepResult>;
  sweep?(effort: string, dry: boolean, skip?: string[]): Promise<string[]>;
  retire?(effort: string, dry: boolean): Promise<string[]>;
  doctor?(effort: string): Promise<string[]>;
  /** The checkout commands (shared/checkoutActions.ts) the effort's CLI has: what the checkout map's lanes offer. */
  checkoutActions?(effort: string): Promise<string[]>;
  /**
   * Runs a checkout command on the checkout at `path`, as `rex-effort -e EFFORT ACTION …` would: the effort's own
   * checkouts give its arguments; `name` is a new fork's. Resolves to what the CLI printed; rejects with its refusal.
   */
  checkoutAction?(effort: string, action: string, path: string, name?: string, expected?: CheckoutIdentity): Promise<string>;
  /** `retire BLOCK`: closes exactly that block (any but the orchestrator) and archives it; the lines it printed. */
  closeBlock?(effort: string, blockId: string): Promise<string[]>;
  /**
   * `reopen BLOCK`: an agent whose Rex block or session is gone (any block it ran in names it) resumes its recorded
   * conversation in a new block; one still running is left alone (`reopened: false`).
   */
  reopen?(effort: string, blockId: string): Promise<ReopenResult>;
  /** The effort's closed blocks, newest first. Afterwards `transcript` and `capture` serve their saved chat and screen. */
  archived?(effort: string): Promise<ArchivedBlock[]>;
  /** `close`: dry = what it would do (uncommitted work first); otherwise handoff, archive every block, kill the session. */
  closeEffort?(effort: string, dry: boolean): Promise<string[]>;
  /** The handoff: written fresh while the effort is live; an archived effort's last one. */
  handoff?(effort: string): Promise<Handoff>;
  notes?(effort: string): Promise<Note[]>;
  /** Adds a dated note; answers the notes after it, newest first. */
  addNote?(effort: string, text: string): Promise<Note[]>;
  /** `rex-effort new`: makes the session, its Orchestrator and Board windows, and the effort config. */
  newEffort?(req: NewEffortRequest): Promise<NewEffort>;
  /** Explicitly create or open the dedicated lead for a real member effort. Remote hosts fail until supported. */
  inspectProject?(effort: string): Promise<ProjectSelection>;
  projectProvider?(effort: string): Promise<{ agent: string; existing: boolean }>;
  leadBinding?(effort: string, block: string, project: string): Promise<LeadBindingResult>;
  openProjectLead?(effort: string, host: Host, agent?: "claude" | "codex", expectedProject?: string): Promise<NewEffort>;
  /**
   * The connections to other hosts (burst.json `hosts`) and each one's state. A host runs its own engine and bridge
   * (`rex-effort serve --http`); its efforts join the portfolio. Optional: an older bridge has none.
   */
  hosts?(): Promise<import("./hostIds.ts").HostStatus[]>;
  /**
   * Adds a connection or changes its address (url), or removes it (null); the list after it. `password` is the
   * host's bridge password: a string saves it (checked with the host first when it answers), null forgets it, none
   * keeps what is saved.
   */
  hostSet?(name: string, url: string | null, password?: string | null): Promise<import("./hostIds.ts").HostStatus[]>;
  /**
   * Adds the project whose checkout is at `path` (absolute, on `host`) and opens its Team lead.
   */
  addProject?(host: Host, path: string, agent?: "claude" | "codex"): Promise<NewEffort>;
  /** One level of a host's folders (path none: its home folder), for choosing a project's checkout there. */
  folders?(path?: string | null, host?: Host): Promise<FolderList>;
}

/** The folders in `path` on one host; `repo` marks a checkout (git or jj). `parent` is null at the root. */
export interface FolderList {
  path: string;
  parent: string | null;
  home: string;
  repo: boolean;
  folders: { name: string; path: string; repo: boolean }[];
}

/** The keys the chat's terminal peek can press: enough to work a picker, nothing that types text. */
/**
 * Per harness kind, the slash commands that answer with a picker or a screen in the terminal, not with chat messages:
 * sending one opens the terminal view. Codex and opencode have Claude Code's list until their own is known
 * (harness-commands); a block of no known kind too.
 */
const CLAUDE_TERMINAL = ["model", "config", "permissions", "agents", "mcp", "resume", "status", "help", "memory", "hooks", "login", "logout", "theme", "output-style", "plugin", "skills", "context", "cost", "usage", "doctor", "effort", "fast", "statusline", "vim", "ide", "add-dir", "export", "rewind", "bashes", "tasks", "todos"];
export const TERMINAL_COMMANDS: Record<HarnessKind, readonly string[]> = { claude: CLAUDE_TERMINAL, codex: CLAUDE_TERMINAL, opencode: CLAUDE_TERMINAL };

/** Whether `text` (as sent) is one of those for a block running `harness`. */
export function opensTerminal(harness: string | null, text: string): boolean {
  const name = /^\/([\w-]+)$/.exec(text.trim())?.[1];
  const list = harness && Object.hasOwn(TERMINAL_COMMANDS, harness) ? TERMINAL_COMMANDS[harness as HarnessKind] : CLAUDE_TERMINAL;
  return name !== undefined && list.includes(name);
}

export const TERMINAL_KEYS = ["up", "down", "left", "right", "enter", "esc", "tab", "space", "1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
export type TerminalKey = (typeof TERMINAL_KEYS)[number];

/**
 * One line of an effort's action log (README: Action log): what an acting command did, when (at, ISO) and who ran it
 * (by: the block id, "app", "board", or null). cut: a long field or list was shortened to keep the line under 2 KB.
 */
export type EffortAction = { effort: string; at: string; by: string | null; cut?: boolean } & (
  | {
      action: "burst";
      block: string;
      name: string;
      profile?: string | null;
      harness?: string | null;
      branch?: string | null;
      dir?: string | null;
      brief?: string | null;
      report?: string | null;
      task?: string | null;
    }
  | { action: "send"; block: string; name: string; text: string; source?: { host: Host; effort: string; block: string } }
  | { action: "retire"; block: string; name: string; screen?: string | null; replaced?: boolean }
  /** `rex-effort key`: keys pressed in a block, e.g. to answer a dialog. */
  | { action: "key"; block: string; name: string; keys: string[] }
  | {
      action: "sweep";
      retired: { block: string; name: string }[];
      removed: { path: string; branch: string; pr: number }[];
      kept: { path: string; reason: string }[];
      forgotten: { block: string; name: string }[];
    }
  | { action: "archive"; session: string; closed: { block: string; name: string }[] }
  | { action: "note"; text?: string; cleared?: number }
  | { action: "new"; session: string; path: string; repo: string }
  /** A block's signal (README: Signals): `rex-effort done` / `ask` run in it, or (via "screen") its printed marker. */
  | { action: "done" | "ask"; block: string; name: string; text: string; via?: string | null }
);
