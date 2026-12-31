import { ownsProjectLead } from "./project.ts";
import { leadProblems } from "./leadHealth.ts";
import { blockChain } from "../shared/blockChain.ts";
import { hasFinishContract } from "../shared/workOutcomes.ts";
import { observeBoardWork, PR_FINISH_CHECKS as PR_CHECKS } from "./workOutcomeEvidence.ts";
import { linearCredential } from "../node/linearCredential.ts";
import { AmbiguousProject, projectConfig, projectIdentity, withProjectResolution } from "./projectConfig.ts";
import { projectContextText } from "./projectContext.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  isEffort,
  actions,
  configFiles,
  defaults,
  deliveryWatermark,
  effortSession,
  effortSessionId,
  engineOf,
  followSession,
  loadConfig,
  DamagedStateError,
  emptyState,
  loadState,
  plainSessionConfig,
  rawBlocks,
  record,
  recordRollouts,
  recordScreenSignal,
  sessions,
  stateDir,
  updateState,
  reportSuperseded,
  workRound,
  type Bag,
  type DeliveryWatermark,
} from "./core.ts";
import { branch, changedSince, fetchPrs, repoOf, ticketIds, topLevel, worktrees } from "./gitinfo.ts";
import { linearProjectWork, linearStates, progress } from "./tickets.ts";
import { fill, loadBurst, settings, starter } from "./burst.ts";
import { idle, recorderConf, recorderCell, requestProof } from "./recorder.ts";
import { blockCheckout, checkoutsOf, ownCheckoutRecords } from "./checkouts.ts";
import { otherEffortClaims, otherSessionBlocks, type ElsewhereReaders } from "./checkoutClaims.ts";
import { harnessExitedNotice } from "./supervisor.ts";
import type { MapSource } from "../shared/checkoutMap.ts";
import { accepted, blockStatus, liveStatus, STATUS_LABEL, statusIn, type BlockStatus, type StatusBlock } from "../shared/blockStatus.ts";
import type { InboxItem } from "../shared/effort.ts";
import { attachQueued, queueRows } from "./queue.ts";
import { recordedFailure } from "./harnessFailure.ts";
import { keepCheckouts, readTouches } from "./sharedCheckouts.ts";
export { archived, archiveEntry, saveScreen } from "./upkeep.ts";
export { modelCommand } from "./upkeep.ts";

const agents = (bl: Bag[]) => bl.filter((b) => b.role === "agent" || b.role === "orchestrator");
/** What rex-effort itself recorded about the blocks it started: the project lead's block and each burst's record. */
export interface Started {
  lead?: string;
  spawned?: Bag;
}
/**
 * A block's role. Effort's own blocks are known by what Effort recorded when it started them, never by what their
 * harness has told Rex yet: a harness reports its status to Rex only once it is up (and stops when it exits), so an
 * orchestrator or burst that is still starting, signing in or restarting is still that orchestrator or burst.
 */
export function role(cfg: Bag, b: Bag, started: Started = {}): string {
  if (b.name === "Block" || b.wlabel?.startsWith("Board")) return "cockpit";
  // A legacy project lead uses its full Rex label. A worker in another folder can share its short name.
  const orchestratorLabel = cfg.project_lead ? b.label : b.name;
  // A project lead is its recorded block. An effort's orchestrator is the block Effort labeled with its name in the
  // effort's own session. An unlabeled shell split beside it takes the window's name, so a name alone still needs a
  // harness; so does a legacy lead with no recorded block, which the opener verifies before adopting.
  const labeled = !!b.label && b.label !== "shell";
  if (started.lead ? b.id === started.lead : cfg.orchestrator && orchestratorLabel === cfg.orchestrator && (b.app || (labeled && !cfg.project_lead)))
    return "orchestrator";
  const r = cfg.roles?.find((r: Bag) => new RegExp(r.match, "i").test(b.name));
  if (r) return r.role;
  const rc = recorderConf(cfg);
  if (rc && new RegExp(rc.match, "i").test(b.name)) return "recorder";
  // A burst started with a harness (its record names the harness kind) is an agent; a burst of plain commands is not.
  if (b.app || started.spawned?.[b.id]?.kind) return "agent";
  return b.proc && !["zsh", "bash", "fish", "sh", "login"].includes(b.proc) ? "service" : "shell";
}
export function folder(cfg: Bag, b: Bag, started: Started = {}): string {
  const override = cfg.folders?.find((f: Bag) => new RegExp(f.match, "i").test(b.name));
  return override?.name ?? cfg.role_folders?.[b.role ?? role(cfg, b, started)] ?? basename(repoOf(b.cwd)[0] || "Other");
}
export function roles(cfg: Bag, bl: Bag[], st?: Bag): Bag[] {
  const state = st ?? (cfg.state ? loadState(cfg) : null);
  const started: Started = { lead: cfg.project_lead ? state?.project_lead?.block : undefined, spawned: state?.spawned };
  // The opener verifies the live Rex session and account before adopting a pre-upgrade lead.
  // This hint exposes that check only on the original block with its own registered rollout.
  const recorded = cfg.project_lead && state && !state.project_lead && !state.closed && cfg.orchestrator
    ? bl.filter(b => b.label === cfg.orchestrator && b.state !== "exited" && !state.spawned[b.id] && !state.archived[b.id]
        && state.transcripts[b.id])
    : [];
  const candidate = recorded.length === 1 ? recorded[0] : null;
  const transcript = candidate && state?.transcripts[candidate.id];
  for (const b of bl) {
    b.role = role(cfg, b, started);
    b.needsLeadCheck = b.role === "service" && b === candidate && transcript?.kind === "codex"
      && !!transcript.session_id && !!transcript.transcript_path;
    b.folder ||= folder(cfg, b, started);
  }
  return bl;
}
export function held(b: Bag): string {
  return [...(b.ports || []).map((p: number) => ":" + p), ...(b.holds || [])].join(" ");
}
function annotateState(bl: Bag[], st: Bag) {
  for (const b of bl) {
    b.spawn = st.spawned[b.id] || {};
    b.task = b.spawn.task || "";
    b.predecessor = st.predecessors[b.id] ?? null;
    b.chain = blockChain(st, b.id);
    b.conversation = st.transcripts[b.id]?.session_id ?? null;
    b.holds = st.holds[b.id] || [];
    b.verdict = st.verdicts?.[b.id] ?? null;
    b.work_round = workRound(st, b.id).number;
  }
}
export function seen(value: unknown, sig?: Bag | null): boolean {
  return !!(sig && value && (value === sig.at || (sig.via && value === sig.text)));
}
type SignalKind = "done" | "ask";
type ScreenSignals = "observe" | "recorded";
const signalKinds = ["done", "ask"] as const;
// Bursts running plain commands have no Rex harness status, but they can still report work.
const reportsSignals = (block: Bag, spawned?: Bag) =>
  block.role === "agent" || (block.role === "shell" && !!spawned?.[block.id]);
const signalsOf = (log: Bag[], block: Bag) =>
  log.filter(a => a.by === block.id && signalKinds.some(kind => a.action === kind) && typeof a.text === "string");

function screenSignal(block: Bag, kind: SignalKind, mine: Bag[]): Bag | undefined {
  const text = block["screen_" + kind];
  const previous = mine.findLast(a => a.action === kind);
  if (!text || mine.some(a => a.action === kind && !a.via) || previous?.text === text) return;
  const fields: Bag = { by: block.id, block: block.id, name: block.name, text, via: "screen" };
  // A read-only snapshot and the writer must identify the same marker without using observation time.
  if (kind === "done")
    fields.generation = createHash("sha256").update(JSON.stringify([previous?.at ?? null, text])).digest("hex");
  return fields;
}

function sawScreenSignal(cfg: Bag, block: Bag, kind: SignalKind) {
  console.error(`rex-effort: ${block.name} printed ${cfg[kind + "_marker"]} instead of running rex-effort ${kind}: recorded from its screen`);
}

type HostScreenObservation = { block: Bag; candidates: Partial<Record<SignalKind, { fields: Bag; watermark: DeliveryWatermark }>> };
export type SuppressedScreenSignals = Map<string, Partial<Record<SignalKind, string>>>;

/** Capture the audit position alongside fresh Rex blocks before waiting on any work locks. */
export function observeHostScreenSignals(cfg: Bag, blocks: Bag[]): HostScreenObservation[] {
  let log: Bag[] | undefined;
  return blocks.map(block => {
    const candidates: HostScreenObservation["candidates"] = {};
    if (block.screen_done || block.screen_ask) {
      log ??= actions(cfg, null);
      const mine = signalsOf(log, block);
      const watermark = deliveryWatermark(log, block.id);
      for (const kind of signalKinds) {
        const fields = screenSignal(block, kind, mine);
        if (fields) candidates[kind] = { fields, watermark };
      }
    }
    return { block, candidates };
  });
}

/** Retain superseded text only while its exact marker remains on a live agent's screen. */
export async function persistHostScreenSignals(
  cfg: Bag, observations: HostScreenObservation[], live: Bag[], suppressed: SuppressedScreenSignals, signal: AbortSignal,
) {
  const spawned = live.some(block => block.role === "shell") ? loadState(cfg).spawned : undefined;
  const eligible = new Set(live.filter(block => reportsSignals(block, spawned)).map(block => block.id));
  for (const id of suppressed.keys()) if (!eligible.has(id)) suppressed.delete(id);
  for (const { block, candidates } of observations) {
    if (!eligible.has(block.id)) continue;
    const stale = suppressed.get(block.id) ?? {};
    for (const kind of signalKinds) {
      const text = block["screen_" + kind];
      if (stale[kind] && stale[kind] === text) continue;
      delete stale[kind];
      const candidate = candidates[kind];
      if (!candidate) continue;
      const { fields, watermark } = candidate;
      if (await recordScreenSignal(cfg, kind, fields, watermark, signal)) sawScreenSignal(cfg, block, kind);
      else stale[kind] = text;
    }
    if (stale.done || stale.ask) suppressed.set(block.id, stale);
    else suppressed.delete(block.id);
  }
}

/** A persisted DONE for the current round can outlive its rotating audit entry. */
function currentReport(st: Bag, block: string) {
  const { number, done } = workRound(st, block);
  return number > 0 && done && typeof done.digest === "string" && /^[0-9a-f]{64}$/.test(done.digest)
    && typeof done.at === "string" && Number.isFinite(Date.parse(done.at)) ? done : undefined;
}

export function signals(cfg: Bag, bl: Bag[], st: Bag, write = false, log = actions(cfg, null), screen: ScreenSignals = "observe") {
  const marks: Bag = {};
  for (const b of bl.filter(block => reportsSignals(block, st.spawned))) {
    // Status-only and action-only refreshes reuse blocks. Restore Rex's question
    // before applying a standing signal or a nudge-generated question again.
    b.status_question ??= b.question || "";
    b.status_sure ??= !!b.sure;
    b.question = b.status_question;
    b.sure = b.status_sure;
    const mine = signalsOf(log, b);
    if (screen === "observe") {
      for (const kind of signalKinds) {
        const fields = screenSignal(b, kind, mine);
        if (!fields) continue;
        if (write) {
          mine.push(JSON.parse(record(cfg, kind, fields)));
          if (kind === "done") {
            st.work_rounds = loadState(cfg).work_rounds;
            b.work_round = workRound(st, b.id).number;
          }
          sawScreenSignal(cfg, b, kind);
        } else mine.push({ action: kind, effort: cfg.name, at: new Date().toISOString(), ...fields });
      }
    }
    let sig: Bag | null = mine.at(-1) ?? null;
    const w = st.waited[b.id] || {};
    // Watch the same durable report for a later Rex turn even after its audit entry rotates away.
    // A later signal already observed there outranks it: marking the report again would forget that signal.
    const report = currentReport(st, b.id);
    const observed = sig ?? (report && Date.parse(w.at) > Date.parse(report.at) ? undefined : report);
    if (observed && w.at === observed.at && (w.over || b.state === "working")) {
      if (!w.over) marks[b.id] = { at: observed.at, over: true };
      sig = null;
    } else if (
      observed &&
      b.state !== "working" &&
      b.state !== "" &&
      Date.parse(b.since) > Date.parse(observed.at) &&
      w.at !== observed.at
    ) {
      marks[b.id] = { at: observed.at };
    }
    if (sig) {
      const idx = log.indexOf(sig);
      if (
        // A message to the block, or a rejection delivered to it, answers its signal.
        (idx >= 0 && log.slice(idx + 1).some((a) => ["send", "reject"].includes(a.action) && a.block === b.id)) ||
        (sig.via && sig.action === "ask" && b.screen_ask !== sig.text)
      )
        sig = null;
    }
    b.signal = sig;
    b.done = sig?.action === "done" ? sig.text : "";
    b.ask = sig?.action === "ask" ? sig.text : "";
    if (b.ask) {
      b.question = b.ask;
      b.sure = true;
    }
  }
  if (write && Object.keys(marks).length) {
    updateState(cfg, (cur) => Object.assign(cur.waited, marks));
    Object.assign(st.waited, marks);
  }
  return bl;
}
const checked = new Map<string, { at: number; result: [boolean, string] }>();
export function runCheck(command: string, cwd: string, env: Record<string, string>): [boolean, string] {
  const key = JSON.stringify([command, cwd, env]);
  const cached = checked.get(key);
  if (cached && Date.now() - cached.at < 30_000) return cached.result;
  const check = spawnSync(command, {
    shell: true,
    cwd: cwd || undefined,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 20_000,
  });
  const output = check.error?.message || ((check.stdout || "") + (check.stderr || "")).trim().split("\n").at(-1) || "";
  const result: [boolean, string] = [check.status === 0, output.trim().slice(0, 200)];
  if (checked.size > 1000) checked.clear();
  checked.set(key, { at: Date.now(), result });
  return result;
}
/** The finish checks that need a pull request. */
export { PR_FINISH_CHECKS as PR_CHECKS } from "./workOutcomeEvidence.ts";
/** A Git checkout with no GitHub origin: `rex-effort pr` cannot open a pull request from it. */
export function noRemote(dir?: string | null): boolean {
  if (!dir) return false;
  const [top, repo] = repoOf(dir);
  return !!top && !repo;
}
/** The checks a burst finishes on. In a checkout with no GitHub origin its PR checks cannot be met, so the burst
 * finishes on its commits and the rest (its report) instead of being held unfinished for a PR it cannot open. The
 * same holds for a burst that changed nothing: there is nothing a PR could hold. */
export function finishChecks(sp: Bag): string[] {
  const checks = contractChecks(sp);
  // `done` found nothing a PR could hold (checkoutStart.ts changedNothing): the burst finishes on the rest.
  return sp.nothing_to_publish ? checks.filter((c) => !PR_CHECKS.includes(c)) : checks;
}
function contractChecks(sp: Bag): string[] {
  if (hasFinishContract(sp.finish_contract) && sp.finish_contract.intent !== "unknown") return sp.finish_contract.checks;
  const checks: string[] = sp.checks || [];
  return checks.some((c) => PR_CHECKS.includes(c)) && noRemote(sp.dir) ? checks.filter((c) => !PR_CHECKS.includes(c)) : checks;
}
function declaredChecks(sp: Bag): string[] {
  return hasFinishContract(sp.finish_contract) ? sp.finish_contract.checks : sp.checks || [];
}
export function unmet(
  b: Bag, commands: Bag = {}, texts: Bag = starter.texts, checks?: readonly string[],
): [string, string][] {
  const sp = b.spawn || {},
    ps: Bag[] = b.prs || [],
    pr = ps.find((p) => p.state === "OPEN") || ps[0];
  const left: [string, string][] = [];
  for (const c of checks ?? finishChecks(sp)) {
    let key = c,
      output = "";
    switch (c) {
      case "report":
        if (sp.report && existsSync(sp.report)) continue;
        break;
      case "pr":
        if (pr) continue;
        break;
      case "green":
        if (pr?.state !== "OPEN" || ["", "SUCCESS"].includes(pr.ci)) continue;
        break;
      case "proof":
        if (pr?.state !== "OPEN" || pr.proof_ok) continue;
        break;
      default:
        if (!Object.hasOwn(commands, c)) key = "unknown";
        else {
          const [met, out] = runCheck(commands[c], sp.dir, {
            REX_EFFORT_BLOCK: b.name,
            REX_EFFORT_DIR: sp.dir || "",
            REX_EFFORT_REPORT: sp.report || "",
            REX_EFFORT_PR: String(pr?.n ?? ""),
          });
          if (met) continue;
          key = "custom";
          output = out ? ": " + out : "";
        }
    }
    left.push([
      c,
      fill(texts.left[key], {
        check: c,
        name: b.name,
        report: sp.report || "",
        n: pr?.n ?? "",
        ci: pr?.ci?.toLowerCase() || "",
        output,
      }),
    ]);
  }
  return left;
}
function applyTriage(cfg: Bag, b: Bag, st: Bag, left: [string, string][]) {
  b.left = left;
  const idle = ["idle", "done"].includes(b.state);
  const round = workRound(st, b.id);
  const done = currentReport(st, b.id);
  // DONE belongs to the current work round, not to a report path or a surviving inbox item.
  // A new send clears the round's DONE; an observed new Rex turn or a later question also supersedes it.
  const reported = b.role === "agent" && (round.number > 0
    ? !!done && !reportSuperseded(st, b.id)
      && !(b.signal?.action === "ask" && Date.parse(b.signal.at) >= Date.parse(done.at))
    : !!b.done);
  b.reported_done = reported && left.length === 0;
  // Accepted work needs attention only if the block later asks another question.
  if (accepted(b.verdict)) {
    b.left = [];
    b.unfinished = "";
    if (!(b.signal?.action === "ask" && Date.parse(b.signal.at) > Date.parse(b.verdict.at))) b.question = "";
    return;
  }
  b.unfinished = idle || b.done || reported ? left.map(([, text]) => text).join("; ") : "";
  if (left.length) {
    b.done = "";
    const n = st.nudged[b.id]?.n || 0;
    if (n >= cfg.nudge_max && idle && !b.question) {
      b.question = `still unfinished after ${n} nudges: ${b.unfinished}`;
      b.sure = true;
    }
  }
}

/**
 * A burst whose harness stopped on an error asks you about it (EFT-323, EFT-324): Rex's "error" state, or the error its
 * last turn ended on in the harness's own record. As a question it is in Needs you, `blocks` shows ASK, not LEFT, and
 * nudges leave it alone, since typing the finish line again into a harness that cannot run a turn only hides the error.
 */
export function harnessFailures(bl: Bag[], st: Bag, texts: Bag) {
  for (const b of bl) {
    delete b.question_id; // a block a refresh reuses: last refresh's failure is not this one's
    if (b.role !== "agent" || !Object.keys(b.spawn ?? {}).length || b.state === "working" || b.question) continue;
    const t = st.transcripts?.[b.id];
    const failure =
      b.state === "error"
        ? { text: b.now || b.msg || "its harness reported an error", occurrence: "rex:" + (b.since || "") }
        : recordedFailure(t?.kind || b.spawn?.kind || "claude", t?.transcript_path);
    if (!failure) continue;
    b.failed = failure.text;
    b.question = fill(texts.harness_failed, { name: b.name, error: failure.text });
    // Answering or dismissing it answers this failure, not a later one with the same words.
    b.question_id = "failure:" + failure.occurrence;
    b.sure = true;
  }
}

function triagedRows(bl: Bag[], st: Bag): [Bag[], Bag[]] {
  return [
    bl.filter(b => b.question && ![b.question_id ?? b.question, b.signal?.at ?? b.question_id ?? b.question].includes(st.answered[b.id])),
    bl.filter(b => b.role === "agent" && b.done && !seen(st.done_seen[b.id], b.signal)
      && !(b.prs?.length && b.prs.every((p: Bag) => ["MERGED", "CLOSED"].includes(p.state)))),
  ];
}

export function triage(cfg: Bag, bl: Bag[], st: Bag, conf: Bag = {}): [Bag[], Bag[]] {
  for (const b of bl) applyTriage(cfg, b, st, b.role === "agent" ? unmet(b, conf.check_commands, conf.texts) : []);
  return triagedRows(bl, st);
}

export function boardQuestionKey(block: Bag) {
  // A harness failure has no signal: its occurrence tells a retry's failure from the one a client still shows.
  const at = block.signal?.action === "ask" ? block.signal.at : (block.question_id ?? null);
  return createHash("sha256").update(JSON.stringify([block.id, block.work_round, at, block.question])).digest("hex");
}

/** Observe the selected block again under its work lock without rerunning unrelated project checks. */
export function currentBoardItem(cfg: Bag, b: Bag, prior: Bag, st: Bag, kind: SignalKind, screen: ScreenSignals): Bag | undefined {
  b.role = role(cfg, b, { lead: cfg.project_lead ? st.project_lead?.block : undefined, spawned: st.spawned });
  if (!agents([b]).length) return;
  b.prs = prior.prs;
  annotateState([b], st);
  if (b.work_round !== prior.work_round) return;
  const log = actions(cfg, null);
  signals(cfg, [b], st, false, log, screen);
  // The same failure question the Board showed, or an answer to it is refused as stale.
  harnessFailures([b], st, loadBurst(cfg).texts);
  // A non-owner can still observe a printed marker. Its temporary timestamp should remain stable for the same marker.
  const sig = b.signal, old = prior.signal;
  if (sig?.via && !log.includes(sig) && old?.via === sig.via && old.action === sig.action &&
      old.text === sig.text && old.generation === sig.generation) sig.at = old.at;
  applyTriage(cfg, b, st, prior.left ?? []);
  return triagedRows([b], st)[kind === "ask" ? 0 : 1][0];
}

export function mergeReady(pr: Bag, need: string[] = defaults.merge_ready, commands: Bag = {}): boolean {
  const builtins: Bag = {
    ready: !pr.draft,
    green: pr.ci === "SUCCESS",
    approved: pr.review === "APPROVED",
    proof: pr.needs_proof ? pr.proof_ok : pr.cell.startsWith("✓") || pr.cell === "n/a",
  };
  return (
    pr.state === "OPEN" &&
    need.every((c) =>
      Object.hasOwn(builtins, c)
        ? builtins[c]
        : pr.worktree &&
          Object.hasOwn(commands, c) &&
          runCheck(commands[c], pr.worktree, { REX_EFFORT_PR: String(pr.n), REX_EFFORT_DIR: pr.worktree })[0],
    )
  );
}
function retireCandidates(bl: Bag[], prs: Bag[]): Bag[] {
  return bl.filter((b) => {
    const mine = prs.filter((p) => p.block?.id === b.id);
    return (
      b.role === "agent" &&
      b.state !== "working" &&
      mine.length &&
      mine.every((p) => ["MERGED", "CLOSED"].includes(p.state))
    );
  });
}
export interface CollectOptions {
  sid?: string;
  blocks?: Bag[];
  prs?: (...args: Parameters<typeof fetchPrs>) => Bag[] | Promise<Bag[]>;
  writeSignals?: boolean;
  screenSignals?: ScreenSignals;
  engine?: string | null;
  forcePoll?: boolean;
  retryWork?: boolean;
  panelErrors?: boolean;
  /** Other efforts' records and other Rex sessions' blocks: what keeps another effort's checkout from being an orphan. */
  elsewhere?: ElsewhereReaders;
}
export async function collect(cfg: Bag, opts: CollectOptions = {}): Promise<Bag> {
  return withProjectResolution(() => collectResolved(cfg,opts));
}
async function collectResolved(cfg: Bag, opts: CollectOptions): Promise<Bag> {
  const sid = opts.sid || effortSessionId(cfg);
  const st = loadState(cfg);
  const bl = roles(cfg, opts.blocks ?? rawBlocks(sid, cfg), st),
    agentBlocks = agents(bl),
    recorders = bl.filter((b) => b.role === "recorder");
  projectIdentity(cfg,bl);
  const checkouts = new Map(bl.map((b) => repoOf(b.cwd)));
  const conf = loadBurst(cfg);
  const rc = recorderConf(cfg, conf.texts);
  const repos = new Set<string>([
    ...cfg.repos,
    ...[...checkouts.values()].filter((r): r is string => !!r),
    ...(rc?.repos || []),
  ]);
  const trees: Record<string, string> = Object.create(null);
  for (const main of checkouts.keys()) if (main) Object.assign(trees, worktrees(main));
  const at = new Map(Object.entries(trees).map(([br, path]) => [path, br]));
  const branchSet = (blocks: Bag[]) =>
    new Set<string>(blocks.map((b) => at.get(b.cwd)).filter((br): br is string => !!br));
  const mine = branchSet(agentBlocks),
    orch = branchSet(agentBlocks.filter((b) => b.role === "orchestrator"));
  const made = new Map<string, string>();
  const records = Object.entries({ ...st.archived, ...st.spawned }) as [string, Bag][];
  for (const [id, r] of records) {
    const br = r.branch || at.get(r.dir || r.cwd || "");
    if (br && !["main", "master"].includes(br)) {
      mine.add(br);
      made.set(br, id);
    }
  }
  const names = [...agentBlocks.map((b) => b.name), ...records.map(([, r]) => r.name || "")];
  const tix = new Set<string>([
    ...cfg.tickets.map((t: string) => t.toUpperCase()),
    ...ticketIds(cfg.ticket, names.join(" ").toUpperCase()),
  ]);
  const cache: Bag = { dir: join(stateDir, ".pr-cache"), ttl: opts.forcePoll ? 0 : cfg.pr_poll_seconds };
  // The poller's records belong to its shared cache; block pointers below belong only to this effort.
  let fetched: Bag[];
  try { fetched = await (opts.prs || fetchPrs)(repos, cfg.ticket, cfg.since_days, (rc || cfg).proof_marker, mine, cache, tix); }
  catch (error) {
    if (!opts.panelErrors) throw error;
    cache.stale = "GitHub is unavailable.";
    fetched = [];
  }
  const allprs = fetched.map((p) => ({ ...p }) as Bag);
  allprs.sort(
    (a, b) =>
      Number(b.state === "OPEN") - Number(a.state === "OPEN") || a.tickets.join().localeCompare(b.tickets.join()),
  );
  const day = Date.now() - 86400_000;
  const lin = await linearStates(allprs.flatMap((p) => p.tickets));
  const oldCompareSize = Object.keys(st.compare).length;
  const todo: Bag[] = [];
  for (const p of allprs) {
    p.via = orch.has(p.branch)
      ? "orchestrator"
      : mine.has(p.branch)
        ? "burst"
        : p.tickets.some((t: string) => tix.has(t))
          ? "ticket"
          : null;
    p.block = null;
    if (p.via) {
      const byTree = agentBlocks.find((b) => trees[p.branch] && b.cwd === trees[p.branch]);
      const byTicket = agentBlocks.find((b) => p.tickets.some((t: string) => b.name.toUpperCase().includes(t)));
      const hits = agentBlocks.filter(
        (b) => b.name !== cfg.orchestrator && new RegExp("(#|--pr )" + Number(p.n) + "\\b").test(b.screen || ""),
      );
      p.block = byTree || byTicket || (hits.length === 1 ? hits[0] : null);
    }
    p.from = made.get(p.branch) ?? null;
    p.worktree = trees[p.branch] ?? null;
    p.recent = p.state === "OPEN" || Date.parse(p.closed) >= day;
    p.linear = p.tickets.flatMap((t: string) => (lin[t] ? [lin[t]] : []));
    const changed = p.rec ? await changedSince(p, p.rec.sha, st.compare) : [];
    const [cell, want] = recorderCell(rc, p, st, recorders, changed);
    p.cell = cell;
    p.proof_ok = !!p.rec && !changed.length;
    p.needs_proof = !!p.block && !!declaredChecks(st.spawned[p.block.id] ?? {}).includes("proof");
    if (p.needs_proof && !rc) p.cell = p.proof_ok ? "✓ " + p.rec.sha.slice(0, 7) : p.rec ? "stale" : "none";
    if (want && p.via && p.state === "OPEN" && !p.draft && p.ci === "SUCCESS" && p.worktree) todo.push(p);
  }
  const free = rc?.auto && rc.setup === "self" ? idle(recorders) : [];
  const sent = rc
    ? todo.slice(0, free.length).map((p, i) => [free[i].name, requestProof(rc, p, free[i], st, true, conf.texts)])
    : [];
  const queued = rc?.auto && rc.setup === "self" ? todo.slice(free.length).map((p) => p.n) : [];
  annotateState(bl, st);
  for (const b of bl) {
    const mine = allprs.filter((p) => p.block === b),
      open = mine.filter((p) => p.state === "OPEN");
    b.prs = open.length ? open : mine;
    b.tickets = [
      ...new Set([
        ...b.prs.flatMap((p: Bag) => p.tickets),
        ...ticketIds(cfg.ticket, (b.name + " " + (at.get(b.cwd) || "")).toUpperCase()),
      ]),
    ].sort();
    b.top = topLevel(b.cwd);
  }
  const own = ownCheckoutRecords(cfg, st);
  const dirty = new Map<string, string[]>();
  const checkoutRows = await checkoutsOf(bl, allprs, {
    forks: st.forks, spawned: st.spawned, archived: st.archived, made: own, policy: st.checkout_policy, touches: readTouches(cfg.state), dirty,
    elsewhere: opts.elsewhere ?? { claims: () => otherEffortClaims(cfg), blocks: () => otherSessionBlocks(sid) },
  });
  if (opts.writeSignals) await keepCheckouts(cfg, checkoutRows, bl, dirty);
  for (const b of bl) Object.assign(b, blockCheckout(b, checkoutRows));
  const queue = queueRows(st, bl, true);
  attachQueued(checkoutRows, queue);
  for (const b of bl)
    b.shared =
      agentBlocks.includes(b) && b.top && !b.spawn?.handed_to
        ? agentBlocks.filter((o) => o !== b && o.top === b.top && !o.spawn?.handed_to).map((o) => o.name)
        : [];
  signals(cfg, agentBlocks, st, opts.writeSignals, undefined, opts.screenSignals);
  harnessFailures(agentBlocks, st, conf.texts);
  const project = conf._projectKey ? projectConfig(cfg) : null,
    [asks, done] = triage(cfg, agentBlocks, st, conf);
  if (opts.writeSignals) {
    try {
      observeBoardWork(cfg, st, agentBlocks, checkoutRows, allprs, conf.check_commands || {},
        !cache.stale && !cache.pending && cache.at ? new Date(cache.at * 1000).toISOString() : undefined);
    } catch { /* Work outcome evidence is optional to the Board's observation. */ }
  }
  const linearWork = await linearProjectWork(project, opts.retryWork);
  if (Object.keys(st.compare).length !== oldCompareSize)
    updateState(cfg, (cur) => Object.assign(cur.compare, st.compare));
  return {
    cfg,
    sid,
    session: cfg.session,
    at: new Date().toISOString(),
    blocks: bl,
    checkouts: checkoutRows,
    queue,
    agent_blocks: agentBlocks,
    recorders,
    prs: allprs,
    old: allprs.filter((p) => !p.recent).length,
    todo,
    sent,
    queued,
    asks,
    done,
    conf,
    merge: allprs.filter((p) => p.via && mergeReady(p, cfg.merge_ready, conf.check_commands)),
    merged_today: allprs.filter((p) => p.state === "MERGED" && Date.parse(p.closed) >= day),
    project_tickets: linearWork.tickets,
    workSources: { linear: linearWork.status, github: !repos.size ? "unconfigured" :
      cache.stale ? (cache.at ? "stale" : "unavailable") : cache.pending ? "loading" : "ready" },
    progress: await progress(cfg.tickets_dir, allprs),
    compare: st.compare,
    requested: st.requested,
    linear: !!(await linearCredential.read().catch(() => undefined)),
    recorder: rc,
    retire: retireCandidates(agentBlocks, allprs),
    repos: [...repos].sort(),
    dry: !opts.writeSignals,
    prs_stale: cache.stale ?? null,
    prs_at: cache.at ?? (repos.size && !cache.stale ? Date.now() / 1000 : null),
    engine: opts.engine === undefined ? engineOf(cfg) : opts.engine,
  };
}
export function patchBlocks(cfg: Bag, d: Bag, bl: Bag[], st = loadState(cfg), write = false, screenSignals?: ScreenSignals): Bag {
  const old = new Map<string, Bag>(d.blocks.map((b: Bag) => [b.id, b]));
  const byid = new Map(bl.map((b) => [b.id, b]));
  for (const b of bl) {
    const o = old.get(b.id);
    b.prs = o?.prs || [];
    b.tickets = o?.tickets || [];
    b.shared = o?.shared || [];
    b.top = b.cwd === o?.cwd ? o?.top : topLevel(b.cwd);
  }
  annotateState(bl, st);
  d.queue = queueRows(st, bl, true);
  if (d.checkouts) attachQueued(d.checkouts, d.queue);
  for (const p of d.prs) if (p.block) p.block = byid.get(p.block.id) || null;
  d.blocks = bl;
  d.agent_blocks = agents(bl);
  d.recorders = bl.filter((b) => b.role === "recorder");
  signals(cfg, d.agent_blocks, st, write, undefined, screenSignals);
  harnessFailures(d.agent_blocks, st, d.conf.texts);
  [d.asks, d.done] = triage(cfg, d.agent_blocks, st, d.conf);
  d.retire = retireCandidates(d.agent_blocks, d.prs);
  d.at = new Date().toISOString();
  return d;
}

/** `live` is Rex's session list (session.list rows). An effort is matched to its session by id when it recorded one. */
export function doctor(cfg: Bag, live?: Bag[], blocks?: Bag[], others = true): string[] {
  live ??= sessions();
  const standing = loadBurst({}).standing.session;
  const session = effortSession(cfg, live);
  if (cfg.session === standing && !session) return [];
  const out = settings(cfg)
    .filter((r) => r.problem)
    .map((r) => `setting ${r.key}: ${r.problem}`);
  // State first: reading this effort's blocks needs it, so a damaged file is reported before anything else reads it.
  let st: Bag;
  try {
    st = loadState(cfg);
  } catch (e) {
    if (!(e instanceof DamagedStateError)) throw e;
    // Nothing else about this effort can be judged until its state is repaired. Other efforts still can.
    return [e.message, ...out, ...(others ? otherEffortProblems(cfg, live, standing) : [])];
  }
  const bl = blocks ?? (session ? roles(cfg, rawBlocks(session.session_id, cfg), st) : []);
  const ids = new Set(bl.map((b) => b.id));
  if (!session && cfg.session !== standing) {
    // With no effort file, the name is neither an effort nor a session: there is no file to fix.
    if (!cfg._path) out.push(`no effort or Rex session named '${cfg.session}': rex-effort new ${JSON.stringify(cfg.session)} starts one`);
    else if (!st.closed) out.push(`no Rex session named '${cfg.session}': rex-effort new, or fix "session" in ${cfg._path}`);
    return out;
  }
  if (cfg._path && !engineOf(cfg))
    out.push(
      "nothing acts for this effort (no rex-effort serve, no Board): DONE lines go unnoticed and nothing is nudged; start the Mac app, run rex-effort serve --install, or rex-effort open",
    );
  if (cfg.board_window && !bl.some((b) => b.role === "cockpit")) out.push("no Board window: rex-effort open");
  const orchestrator = bl.find((b) => b.role === "orchestrator");
  // Its block is still the orchestrator after its harness exits; what is wrong is the harness, and how to restart it.
  if (orchestrator && !orchestrator.app && orchestrator.screen?.trimEnd().replace(/\s+/g, " ").endsWith(harnessExitedNotice))
    out.push(`the orchestrator's harness exited: press Enter in its block (${orchestrator.name}) to restart it, or rex-effort switch`);
  if (!orchestrator)
    out.push(
      cfg.orchestrator
        ? "no orchestrator block labeled " + cfg.orchestrator
        : "no orchestrator configured: rex-effort config set orchestrator Orchestrator",
    );
  const gone = Object.keys(st.spawned).filter((k) => !ids.has(k) && !st.archived[k]);
  if (gone.length)
    out.push(
      `${gone.length} burst${gone.length === 1 ? "" : "s"} in state with no block (${gone.map((k) => st.spawned[k].name).join(", ")}): rex-effort sweep --yes`,
    );
  // service:NAME is a port leased for a service still starting; sweep frees one left by a killed start.
  const lost = Object.keys(st.holds).find((k) => !ids.has(k) && !st.spawned[k] && !k.startsWith("service:"));
  if (lost) out.push(`holds for a block that is gone (${lost.slice(-8)}): rex-effort sweep --yes`);
  if (others) out.push(...otherEffortProblems(cfg, live, standing));
  return out;
}
/** What doctor says about the other efforts on this host: one whose session is gone, or whose files are damaged. */
function otherEffortProblems(cfg: Bag, live: Bag[], standing: string): string[] {
  const out: string[] = [];
  for (const path of configFiles()) {
    if (path === cfg._path) continue;
    let other: Bag;
    try {
      other = loadConfig(path);
    } catch (e) {
      out.push(`effort ${basename(path, ".json")}: its config ${path} cannot be read (${(e as Error).message})`);
      continue;
    }
    let closed = false;
    try {
      closed = !!other.state && !!loadState(other).closed;
    } catch (e) {
      if (!(e instanceof DamagedStateError)) throw e;
      out.push(e.message);
      continue;
    }
    if (other.session !== standing && !effortSession(other, live) && !closed)
      out.push(
        `effort ${other.name}: its session '${other.session}' is gone; remove ${other.name}.json if the effort is over`,
      );
  }
  return out;
}

function stamp(date: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
export async function handoffText(cfg: Bag, d?: Bag): Promise<string> {
  d ??= await collect(cfg);
  const st = loadState(cfg),
    asks = new Set(d.asks.map((b: Bag) => b.id)),
    ready = new Set<Bag>(d.merge ?? []),
    status = statusOf(d),
    tick = String.fromCharCode(96),
    texts = loadBurst(cfg).texts;
  const out = [
    `# Handoff: ${cfg.session} (${stamp(new Date())})`,
    "",
    ...(d.sid ? [`Rex session ${tick}${d.sid}${tick}`, ""] : []),
    "Regenerate with " +
      tick +
      "rex-effort handoff" +
      tick +
      "; add notes with " +
      tick +
      'rex-effort note "..."' +
      tick +
      ".",
    "",
    ...(projectIdentity(cfg) ? [fill(texts.project_context, { context: projectContextText(projectConfig(cfg), texts.project_fields) }), ""] : []),
    fill(texts[cfg.project_lead ? "project_lead" : "orchestrator"], { project: cfg.project?.root || "", checkout: cfg.project?.root || "" }),
    "",
    "## Blocks",
  ];
  for (const b of d.blocks) {
    if (b.role === "cockpit") continue;
    out.push(
      "",
      // Its status as every view shows it (shared/blockStatus), not Rex's raw state: an orchestrator with an ASK needs you.
      `### ${b.name} (${b.role}, ${STATUS_LABEL[status(b)].toLowerCase()}, ${b.placed ? "placed" : "detached"})`,
      `- id ${tick}${b.id}${tick}, dir ${tick}${b.cwd || "-"}${tick}, branch ${tick}${branch(b.cwd) || "-"}${tick}`,
    );
    if (st.predecessors?.[b.id]) out.push(`- previous block ${tick}${st.predecessors[b.id]}${tick}`);
    if (b.spawn?.parent) out.push(`- parent block ${tick}${b.spawn.parent}${tick}`);
    if (b.tickets.length || b.task)
      out.push("- " + (b.tickets.length ? "tickets " + b.tickets.join(", ") : "task " + b.task));
    if (Object.keys(b.spawn || {}).length)
      out.push(
        `- brief ${tick}${b.spawn.brief}${tick}; report ${tick}${b.spawn.report}${tick} (${b.spawn.report && existsSync(b.spawn.report) ? "exists" : "not written yet"})`,
      );
    if (b.done) out.push("- DONE: " + b.done);
    if (b.verdict) out.push(`- ${b.verdict.verdict} ${stamp(new Date(b.verdict.at))}${b.verdict.text ? ": " + b.verdict.text : ""}`);
    if (asks.has(b.id)) out.push("- ASK: " + b.question);
    if (held(b)) out.push("- holds " + held(b));
    if (b.checkout_role) out.push(`- ${b.checkout_role} in ${tick}${b.checkout}${tick}`);
    if (b.shared.length) out.push("- shares its checkout with " + b.shared.join(", "));
    if (b.prs.length) out.push("- PRs " + b.prs.map((p: Bag) => `${p.repo}#${p.n} ${p.state}`).join(", "));
  }
  // The effort's open PRs, marked ready to merge by the same rule as the Board's count (config merge_ready); PRs of
  // yours in these repos that are not the effort's are listed apart, so neither list reads as the other.
  const prLine = (p: Bag) =>
    `- ${p.repo}#${p.n} ${p.tickets.join(",")} ${p.title} (ci ${p.ci || "-"}, review ${p.review || "-"}, block ${p.block?.name || "-"}${ready.has(p) ? ", ready to merge" : ""})`;
  const open = d.prs.filter((p: Bag) => p.state === "OPEN" && p.via).map(prLine);
  const others = d.prs.filter((p: Bag) => p.state === "OPEN" && !p.via).map(prLine);
  const queued = (d.queue ?? []).map(
    (q: Bag) => `${q.position}. ${q.name} after ${q.after_name} (${q.status}${q.error ? ": " + q.error : ""}) in ${tick}${q.checkout || "-"}${tick}: ${q.task || "-"}`,
  );
  if (queued.length) out.push("", "## Queued bursts", "", ...queued);
  out.push(
    "",
    "## Open PRs",
    ...(open.length ? open : ["- none"]),
    ...(others.length ? ["", "## Other open PRs in these repos", "", ...others] : []),
    "",
    "## Notes",
    ...(st.notes.length ? st.notes.map((n: string, i: number) => `${i + 1}. ${n}`) : ["- none"]),
  );
  const text = out.join("\n") + "\n";
  mkdirSync(dirname(cfg.state), { recursive: true });
  writeFileSync(join(dirname(cfg.state), "handoff.md"), text);
  return text;
}
export async function handoff(cfg: Bag, live?: boolean, data?: Bag): Promise<Bag> {
  if (live === undefined) {
    try {
      live = !!effortSessionId(cfg);
    } catch {
      live = false;
    }
  }
  if (live) return { text: await handoffText(cfg, data), at: new Date().toISOString(), final: false };
  const path = join(dirname(cfg.state), "handoff.md");
  try {
    return { text: readFileSync(path, "utf8"), at: statSync(path).mtime.toISOString(), final: true };
  } catch {
    return { text: "", at: null, final: true };
  }
}
const ci: Record<string, string> = {
  SUCCESS: "pass",
  FAILURE: "fail",
  ERROR: "fail",
  PENDING: "pending",
  EXPECTED: "pending",
};
const chat = (p: Bag) => p.block?.id ?? p.from ?? null;
/** The checkout map's part of one collected effort (shared/checkoutMap.ts), for `board` and the terminal Board. */
export function mapSource(d: Bag): MapSource {
  const ready = new Set<Bag>(d.merge);
  return {
    effort: d.session,
    checkouts: d.checkouts ?? [],
    blocks: d.blocks,
    prs: d.prs.map((p: Bag) => ({ url: p.url, state: String(p.state).toLowerCase(), ci: ci[p.ci] ?? null, merge_ready: ready.has(p) })),
    // Needs you, as the inbox has it: asks, and merge decisions while PR status is current.
    asks: [...new Set([...d.asks.map((b: Bag) => b.id), ...(d.prs_stale ? [] : d.merge ?? []).flatMap((p: Bag) => (chat(p) ? [chat(p)] : []))])],
    reported: (d.done ?? []).map((b: Bag) => b.id),
  };
}
/**
 * Each block's one status (shared/blockStatus), with the inbox flags the checkout map uses: the handoff, `board --json`
 * and the text Board say what the app says, never Rex's raw state (which is "" for a plain command, EFT-344).
 */
export function statusOf(d: Bag): (b: Bag) => BlockStatus {
  const source = mapSource(d), asks = new Set(source.asks), reported = new Set(source.reported);
  return b => blockStatus(b as StatusBlock, { asks: asks.has(b.id), reported: reported.has(b.id) });
}
function prJson(p: Bag, ready: Set<Bag>): Bag {
  return {
    repo: p.repo,
    n: p.n,
    url: p.url,
    title: p.title,
    state: p.state.toLowerCase(),
    draft: p.draft ?? null,
    ci: ci[p.ci] ?? null,
    review: p.review?.toLowerCase().replaceAll("_", " ") || null,
    merge_ready: ready.has(p),
    tickets: p.tickets,
    block: chat(p),
    via: p.via ?? null,
  };
}
function blockJson(b: Bag, ready: Set<Bag>, tr: Bag): Bag {
  const sp = b.spawn || {},
    app = b.app?.toLowerCase();
  return {
    ...(b.predecessor ? { predecessor: b.predecessor } : {}),
    id: b.id,
    work_round: b.work_round,
    ...(b.chain?.length > 1 ? { agent: b.chain[0], previous: b.chain.slice(0, -1) } : {}),
    ...(b.conversation ? { conversation: b.conversation } : {}),
    name: b.name,
    role: b.role,
    ...(b.needsLeadCheck && { needsLeadCheck: true }),
    state: b.state,
    ...(typeof b.reported_done === "boolean" ? { reported_done: b.reported_done } : {}),
    folder: b.placed ? null : b.folder || null,
    placed: b.placed,
    host: "local",
    cwd: b.cwd,
    ports: b.ports || [],
    holds: b.holds || [],
    now: b.now,
    task: b.task || "",
    ticket: b.tickets?.[0] ?? null,
    prs: (b.prs || []).map((p: Bag) => prJson(p, ready)),
    parent: sp.parent ?? null,
    profile: sp.profile ?? null,
    until: sp.until ?? null,
    checks: declaredChecks(sp),
    unfinished: b.unfinished || null,
    transcript: tr[b.id]?.transcript_path ?? null,
    brief: sp.brief ?? null,
    report: sp.report ?? null,
    branch: sp.branch ?? null,
    checkout: b.checkout ?? null,
    checkout_role: b.checkout_role ?? null,
    verdict: b.verdict ?? null,
    harness: sp.kind || (app?.startsWith("claude") ? "claude" : app) || null,
    since: b.since || null,
  };
}
export function inbox(d: Bag): Bag[] {
  return [
    ...d.merge.map((p: Bag) => ({
      id: "pr:" + p.url,
      kind: "merge",
      ...(p.head && p.updated ? { generation: JSON.stringify([p.head, p.updated]) } : {}),
      ...(p.head ? { head: p.head } : {}),
      block: chat(p),
      title: `MERGE ${p.tickets.join(",")} · ${p.repo.split("/")[1]}#${p.n}`,
      text: p.title,
      // PR polling is failing: this readiness is as old as the last good poll.
      ...(d.prs_stale ? { confirmed_at: d.prs_at ? new Date(d.prs_at * 1000).toISOString() : null } : {}),
    })),
    ...d.asks.map((b: Bag) => ({
      id: "ask:" + b.id,
      kind: "ask",
      ...(b.signal?.action === "ask" && b.signal.at ? { generation: b.signal.at } : b.question_id ? { generation: b.question_id } : b.since ? { generation: b.since } : {}),
      block: b.id,
      title: "ASK " + b.name,
      text: b.question,
      // Codex's own terminal prompt: what it asks and its choices, so Needs you can answer it.
      ...(b.prompt && b.question === b.prompt.text ? { prompt: b.prompt } : {}),
    })),
    ...d.done.map((b: Bag) => ({
      id: "done:" + b.id,
      kind: "done",
      ...(b.signal?.at ? { at: b.signal.at } : {}),
      ...(b.signal?.generation ? { generation: b.signal.generation } : {}),
      block: b.id,
      title: "DONE " + b.name,
      text: b.done,
      // A DONE after a rejection: what was missing then, to judge against.
      ...(b.verdict ? { verdict: b.verdict } : {}),
    })),
  ];
}
export async function ticketRows(d: Bag): Promise<Bag[]> {
  const urls = new Map<string, string[]>();
  for (const p of d.prs) if (p.via) for (const t of p.tickets) urls.set(t, [...(urls.get(t) || []), p.url]);
  const rows: Bag[] = [];
  for (const p of d.progress) {
    rows.push({ id: p.id, title: p.title, state: "", parent: null, prs: urls.get(p.id) || [] });
    for (const c of p.children)
      rows.push({ id: c.id, title: c.title, state: c.stage, parent: p.id, prs: urls.get(c.id) || [] });
  }
  for (const ticket of d.project_tickets ?? []) {
    const existing = rows.find(row => row.id === ticket.id);
    if (existing) Object.assign(existing,{project:ticket.project,team:ticket.team,context_folders:ticket.context_folders});
    else rows.push({...ticket,prs:urls.get(ticket.id) ?? []});
  }
  const covered = new Set(rows.map((t) => t.id)),
    states = await linearStates(urls.keys());
  for (const id of [...urls.keys()].sort())
    if (!covered.has(id)) rows.push({ id, title: "", state: states[id]?.name || "", parent: null, prs: urls.get(id) });
  return rows;
}
const notices = (cfg: Bag) => {
  const { texts } = loadBurst(cfg);
  return { done: texts.notice_done, ask: texts.notice_ask };
};
export function closedHome(cfg: Bag): Bag {
  return {
    name: cfg.name,
    session: cfg.session,
    host: "local",
    orchestrator: null,
    blocks: [],
    inbox: [],
    prs: [],
    checkouts: [],
    tickets: [],
    at: new Date().toISOString(),
    notices: notices(cfg),
    prs_at: null,
    engine: null,
    actions: actions(cfg),
  };
}
export async function home(cfg: Bag, d: Bag): Promise<Bag> {
  const ready = new Set<Bag>(d.merge);
  const [tr, tickets] = await Promise.all([recordRollouts(cfg, d.blocks), ticketRows(d)]);
  return {
    name: cfg.name,
    session: cfg.session,
    host: "local",
    ...(cfg.project_lead && { leadProject: projectIdentity(cfg)?.key }),
    orchestrator: d.agent_blocks.find((b: Bag) => b.role === "orchestrator")?.id ?? null,
    blocks: d.blocks.map((b: Bag) => blockJson(b, ready, tr)),
    inbox: inbox(d),
    prs: d.prs.map((p: Bag) => prJson(p, ready)),
    checkouts: d.checkouts ?? [],
    queue: d.queue ?? [],
    tickets,
    workSources: d.workSources,
    at: d.at,
    notices: notices(cfg),
    prs_at: d.prs_at ? new Date(d.prs_at * 1000).toISOString() : null,
    engine: d.engine ?? null,
    actions: actions(cfg),
  };
}
export async function board(cfg: Bag) {
  return home(cfg, await collect(cfg, { panelErrors: true }));
}
function projectSummary(cfg: Bag, blocks: Bag[] | undefined, problems: string[]) {
  try {
    const project = projectIdentity(cfg, blocks);
    return project ? { projectKey: project.key, projectName: project.name, isProjectLead: ownsProjectLead(cfg, project.key),
      ...(cfg.project_lead_generation ? { projectLeadGeneration: cfg.project_lead_generation } : {}) } : {};
  } catch (e) {
    if (!(e instanceof AmbiguousProject)) throw e;
    if (!problems.some(problem => problem.endsWith(e.message))) problems.push(e.message);
    return {};
  }
}
export function summary(cfg: Bag, live: boolean, d?: Bag | null, problems: string[] = []): Bag {
  let st: Bag;
  try {
    st = loadState(cfg);
  } catch (e) {
    // A damaged state file is this effort's problem, shown on its row; it never takes the portfolio down.
    if (!(e instanceof DamagedStateError)) throw e;
    st = emptyState();
    if (!problems.includes(e.message)) problems = [e.message, ...problems];
  }
  const since: string[] = (d?.blocks || []).map((b: Bag) => b.since).filter(Boolean);
  since.sort((a, b) => Date.parse(b) - Date.parse(a));
  const items = d ? inbox(d) : null;
  const completions = new Set(d?.done.map((b: Bag) => b.id));
  const activity = d?.blocks
    .filter((b: Bag) => (b.role === "orchestrator" || b.spawn?.profile != null)
      && (b.state === "working" || b.state === "done" || (b.reported_done ?? completions.has(b.id))))
    .map((b: Bag) => ({ id: b.id, name: b.name, role: b.role, profile: b.spawn?.profile ?? null,
      state: b.state, since: b.since || null })) ?? null;
  return {
    name: cfg.name,
    session: cfg.session,
    effort: isEffort(cfg),
    host: "local",
    ...projectSummary(cfg, d?.blocks, problems),
    live,
    problems,
    needs_you: (d?.asks.length ?? 0) + (d?.prs_stale ? 0 : d?.merge.length ?? 0),
    inbox: items,
    activity,
    // Bursts still running: not done, accepted or exited (shared/blockStatus), from the same inbox the effort
    // dashboard reads, so a burst with a merge decision open is live in both.
    live_bursts: d?.blocks.filter((b: Bag) => b.id in st.spawned && liveStatus(statusIn(b as StatusBlock, items as InboxItem[] | null))).length || 0,
    merge_ready: d?.merge.length || 0,
    last_activity: since[0] || null,
    orchestrator: d?.agent_blocks.find((b: Bag) => b.role === "orchestrator")?.id ?? null,
    archived: live ? null : (st.closed ?? null),
  };
}
export async function portfolio(): Promise<Bag[]> {
  const live = sessions();
  const cfgs: Bag[] = [];
  for (const path of configFiles()) {
    try {
      cfgs.push(loadConfig(path));
    } catch {
      /* doctor reports unreadable effort configs */
    }
  }
  const out = await Promise.all(
    cfgs.map(async (cfg) => {
      let d: Bag | undefined;
      const problems: string[] = [];
      const session = effortSession(cfg, live);
      if (session) {
        followSession(cfg, session);
        try {
          d = await collect(cfg, { sid: session.session_id });
          if (d.prs_stale) problems.push(d.prs_stale);
        } catch (e) {
          problems.push("collect failed: " + String(e).slice(-200));
        }
      }
      try {
        problems.unshift(...doctor(cfg, live, d?.blocks, false));
        if (d) problems.push(...(await leadProblems(cfg, loadState(cfg), d.blocks)));
      } catch (e) {
        problems.push("doctor failed: " + String(e).slice(-200));
      }
      return summary(cfg, !!session, d, problems);
    }),
  );
  const owned = new Set(cfgs.map((cfg) => effortSession(cfg, live)?.session_id));
  for (const s of live) if (!owned.has(s.session_id)) out.push(summary(plainSessionConfig(s.label), true));
  return out;
}
