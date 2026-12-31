import { connectionOwner } from "./connectionOwner.ts";
import { engineBuild } from "./engineBuild.ts";
import { withAudience } from "./audience.ts";
import { projectFolders } from "./projectFolders.ts";
import { itemAction, jump, sendKickoff } from "./boardActions.ts";
import type { BoardDetails } from "../shared/projectionProtocol.ts";
import { blockInventory, boardCheckoutLanes, boardDetails, withoutBlockStatus, boardPrDetails, checkoutTree, portfolioPrograms, recordingHistory, sessionInventory } from "./readProjections.ts";
import type { BoardPatch, BoardRevision, EffortHome, EffortSummary } from "../shared/effort.ts";
import { randomUUID } from "node:crypto";
import {
  ENGINE_PROTOCOL_VERSION, engineCapabilities, engineRecord, engineRejection, engineRequestId, EngineError,
  rexEvent, validateEngineRequest, type EngineReply, type EnginePush, type EngineRequest, type EngineUpdate, type RexEvent,
} from "../shared/engineProtocol.ts";
import { archivedScreen } from "../adapters/transcriptHistory.ts";
import { readArchivedReport } from "./archivedReport.ts";
import { lookupBurstOperation } from "./burstReceipts.ts";
import { hostBurstWorkers } from "./burstCreateWorker.ts";
import { runWorkflowInWorker, stopWorkflowWorkers } from "./workflowWorker.ts";
import { createBlockDiffOperation } from "./blockDiffOperation.ts";
import type { PreparedBlockDiff } from "./blockDiff.ts";
import { createDesktopDiagnosticsReceiver } from "./desktopDiagnostics.ts";
import { createTranscriptConnection, resolveDesktopTranscript } from "./desktopTranscript.ts";
import { createTerminalHistoryReader } from "./terminalHistoryWorker.ts";
import { PROVISIONING_TIMEOUT_MS } from "../shared/provisioning.ts";
import { createTerminalLive } from "./terminalLive.ts";
import { staleWhileReading } from "./staleRead.ts";
import { approveTerminal } from "./terminalOperations.ts";
import { checkoutOperation } from "./checkoutOperations.ts";
import { FINISH_OPERATION_TIMEOUT_MS, PR_OPEN_TIMEOUT_MS } from "../shared/finishOperations.ts";
import { hostDelivery } from "./hostDelivery.ts";
import { isReviewOperation, type ReviewRequest } from "../shared/reviewActions.ts";
import { advancedWorkflowTimeout } from "../shared/advancedWorkflow.ts";
import { UPKEEP_TIMEOUT_MS } from "./upkeepOperation.ts";
import { finishWorkerEnvironment } from "./workflowEnvironment.ts";
import { startStandaloneQueue, type QueueScheduler } from "./queue.ts";
import { checkBurstInWorker } from "./burstCheckWorker.ts";
import { authorizeTerminalAttach } from "./terminalAttach.ts";
import { lookupRunWindow } from "./runWindow.ts";
import { callerBurstCheckInput, callerBurstCreateInput, callerBurstResolveInput, callerBurstSelection } from "./callerBurst.ts";
import { traceOperation } from "../node/telemetry.ts";
import { openEngineConnection, ownerPath, socketAccepts, type EngineConnection } from "../node/engineLifecycle.ts";
import { awaitServeLease, recordServeOwner, recoverStaleOwner } from "../node/serveLock.ts";
import { manageLaunchAgent } from "./launchAgent.ts";
export { plist } from "./launchAgent.ts";
import { retryLinearCredentialAccess } from "../node/linearCredential.ts";
import { clearLinearCaches } from "./tickets.ts";
import { projectFiles, projectIdentity, withProjectResolution } from "./projectConfig.ts";
import { spawn, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as equal } from "node:util";
import type { Readable, Writable } from "node:stream";
import {
  acquireLock,
  actions,
  configFiles,
  effortHome,
  effortSession,
  rawBlocks,
  engineOf,
  followSession,
  loadConfig,
  DamagedStateError,
  loadState,
  plainSessionConfig,
  projectBlocks,
  engineResources,
  recordedSession,
  run,
  serveLockPath,
  serveSocketPath,
  sessionRef,
  stateDir,
  successor,
  workLockPath,
  type Bag,
} from "./core.ts";
import {
  archived,
  boardQuestionKey,
  closedHome,
  collect,
  currentBoardItem,
  doctor,
  handoff,
  home,
  observeHostScreenSignals,
  patchBlocks,
  persistHostScreenSignals,
  roles,
  summary,
  type SuppressedScreenSignals,
} from "./model.ts";
import { fetchPrs } from "./gitinfo.ts";
import { leadProblems } from "./leadHealth.ts";
import { autoAct, autoNotify, detachMemo, holdEngine, startDue } from "./acting.ts";
import { WorkTimingRecorder } from "./workTiming.ts";

function connectionCapabilities() {
  try {
    if (connectionOwner().read().status === "ready") return engineCapabilities;
  } catch { /* Corrupt or unreadable state cannot enable edits. */ }
  return {
    ...engineCapabilities,
    operations: engineCapabilities.operations.filter(op => op !== "hosts.connections.edit" && op !== "hosts.connections.lookup"),
  };
}

const log = (e: unknown) => console.error("rex-effort serve: " + String(e).slice(-350));

/** Which effort owns each live Rex session, keyed by session id (EFT-299). A recorded id binds first and is the only
 * thing that binds its effort; a label binds only a config that has no id yet, to a session no id claims. With a
 * complete session list, each owner records its session's id and follows a rename into its config. */
export function sessionOwners(cfgs: Bag[], live: Bag[], follow: boolean): Map<string, Bag> {
  const owners = new Map<string, Bag>();
  for (const recorded of [true, false])
    for (const cfg of cfgs) {
      if (!!recordedSession(cfg) !== recorded) continue;
      const session = effortSession(cfg, live);
      if (session && !owners.has(session.session_id)) owners.set(session.session_id, cfg);
    }
  if (follow)
    for (const [id, cfg] of owners) {
      try { followSession(cfg, live.find((s) => s.session_id === id)!, cfgs); }
      catch (error) { log(error); } // The id still links an effort whose config cannot be written now.
    }
  return owners;
}
const state = (up: boolean): EngineUpdate => ({ link: up ? "up" : "down", engine: "typescript" });
const changed = (old: Bag, next: Bag) => Object.fromEntries(Object.entries(next).filter(([k, v]) => !equal(old[k], v)));
const omits = (old: Bag, next: Bag) => Object.keys(old).some((key) =>
  key !== "revision" && old[key] !== undefined && next[key] === undefined,
);
export function patches(effort: string, old: Bag | null, next: Bag): BoardPatch[] {
  if (
    !old ||
    !equal(
      old.blocks.map((b: Bag) => b.id),
      next.blocks.map((b: Bag) => b.id),
    ) ||
    omits(old, next) || next.blocks.some((block: Bag, index: number) => omits(old.blocks[index], block))
  )
    return [{ effort, home: next as EffortHome }];
  const out: BoardPatch[] = [];
  next.blocks.forEach((b: Bag, i: number) => {
    const fields = changed(old.blocks[i], b);
    if (Object.keys(fields).length) out.push({ effort, block: b.id, fields });
  });
  if (!equal(old.prs, next.prs)) out.push({ effort, prs: next.prs });
  const { blocks: _b, prs: _p, ...rest } = next;
  const fields = changed(old, rest);
  if (Object.keys(fields).some((k) => k !== "at" || out.length > 0)) out.push({ effort, fields });
  return out;
}

type Callback = (m: Bag) => void;
type Pending = { resolve: (value: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };
export class Link {
  fd: number | null = null;
  proc: ChildProcess | null = null;
  stopped = false;
  private task?: Promise<void>;
  private id = 0;
  private pending = new Map<number, Pending>();
  private writes = Promise.resolve();
  private event: (msg: RexEvent) => void;
  private status: (up: boolean) => void;
  constructor(event: (msg: RexEvent) => void, status: (up: boolean) => void) {
    this.event = event;
    this.status = status;
  }
  get up() {
    return this.fd !== null;
  }
  start() {
    this.task = this.loop();
  }
  async close() {
    this.stopped = true;
    this.proc?.kill("SIGKILL");
    await this.task;
  }
  private async loop() {
    while (!this.stopped) {
      try {
        await this.once();
      } catch (e) {
        if (!this.stopped) log(e);
      }
      if (!this.stopped) await delay(500);
    }
  }
  private async once() {
    const dir = mkdtempSync(join(tmpdir(), "rex-effort-link-")),
      fifo = join(dir, "in");
    let child: ChildProcess | undefined;
    try {
      run("mkfifo", "-m", "600", fifo);
      const env = { ...process.env };
      delete env.REX_BLOCK;
      delete env.REX_SESSION;
      const paths = { fifo, snap: join(engineResources, "rex_effort/snap.lua") };
      child = this.proc = spawn(
        "rex",
        ["do", "--all", join(engineResources, "rex_effort/link.lua"), "--args", JSON.stringify(paths)],
        {
          env,
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      let done = false;
      const exited = new Promise<void>((resolve) => {
        const finish = () => {
          done = true;
          resolve();
        };
        child!.once("close", finish);
        child!.once("error", finish);
      });
      createInterface({ input: child.stdout! }).on("line", (line) => {
        let msg: Bag;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (rexEvent(msg)) {
          this.event(msg);
          return;
        }
        const p = this.pending.get(msg.id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(msg.id);
        if (msg.error != null) p.reject(new Error(String(msg.error)));
        else p.resolve(msg.result ?? null);
      });
      const until = Date.now() + 5000;
      while (!done && !this.stopped && Date.now() < until) {
        try {
          this.fd = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK);
          break;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENXIO") throw e;
          await delay(10);
        }
      }
      if (this.fd === null || done || this.stopped) return;
      this.status(true);
      await exited;
    } finally {
      const fd = this.fd;
      this.fd = null;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error("Rex link down"));
      }
      this.pending.clear();
      // Wait for queued writes to see the closed generation before reusing a descriptor.
      await this.writes;
      if (fd !== null) {
        closeSync(fd);
        this.status(false);
      }
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      this.proc = null;
      rmSync(dir, { recursive: true, force: true });
    }
  }
  async request(op: string, params: Bag = {}, timeoutMs = 10_000): Promise<any> {
    const fd = this.fd;
    if (fd === null) return Promise.reject(new Error("Rex link down"));
    const id = ++this.id,
      data = Buffer.from(JSON.stringify({ ...params, id, op }) + "\n");
    const result = await new Promise<any>((resolve, reject) => {
      const timeout = () => {
        this.pending.delete(id);
        reject(new Error("Rex link: no answer to " + op + " in " + timeoutMs / 1000 + " s"));
      };
      this.pending.set(id, { resolve, reject, timer: setTimeout(timeout, timeoutMs) });
      this.writes = this.writes.then(async () => {
        for (let n = 0; n < data.length;) {
          if (this.fd !== fd) return;
          // A partially written line must finish or tear down the link to preserve FIFO framing.
          if (!this.pending.has(id)) {
            if (n) this.proc?.kill();
            return;
          }
          try {
            n += writeSync(fd, data, n, data.length - n);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "EAGAIN") {
              await delay(2);
              continue;
            }
            this.proc?.kill();
            return;
          }
        }
      });
    });
    if (op !== "call" || params.method !== "session.list") return result;
    const sessions = result?.sessions;
    if (Array.isArray(sessions)) return result;
    // Rex serializes an empty Lua table as an object.
    if (sessions !== null && typeof sessions === "object" && Object.keys(sessions).length === 0)
      return { ...result, sessions: [] };
    throw new Error("Rex session.list returned an invalid sessions list");
  }
}

const stamp = (path: string) => statSync(path, { throwIfNoEntry: false, bigint: true })?.mtimeNs.toString() ?? "";
const layoutEvents = new Set([
  "block_created",
  "block_closed",
  "block_label_changed",
  "window_created",
  "window_closed",
  "window_label_changed",
  "session_view_changed",
]);
const deepEvents = new Set(["terminal.process_changed", "terminal.pwd_changed", "terminal.child_exited"]);

function completeTimingSnapshot(raw: Bag): boolean {
  if (raw.gone === true) return false;
  const blocks: unknown = raw.blocks;
  // Lua may encode an empty list as an object. A failed or malformed response cannot close a burst.
  return Array.isArray(blocks)
    ? blocks.every(row => engineRecord(row) && engineRecord(row.block) && typeof row.block.block_id === "string")
    : engineRecord(blocks) && Object.keys(blocks).length === 0;
}

class Live {
  model: ServiceModel;
  cfg: Bag;
  sid: string;
  d: Bag | null = null;
  /** The session's blocks as last read, kept before the Board built from them is ready. */
  blocks?: Bag[];
  page: (EffortHome & { revision: BoardRevision }) | null = null;
  details: BoardDetails | null = null;
  checkoutLanes: ReturnType<typeof boardCheckoutLanes> = [];
  info: Bag | null = null;
  /** Set while this effort's state file cannot be read: its Board and summary say so instead of going stale. */
  damaged: DamagedStateError | null = null;
  problems: string[] = [];
  view: Bag = {};
  lastLayout = Date.now();
  lastPoll = 0;
  polledAt = 0;
  retryWork = false;
  pollError: string | null = null;
  prs: Bag[] = [];
  memo: Bag = { full: 600 };
  want?: Parameters<typeof fetchPrs>;
  wantKey = "";
  poked = false;
  retired = false;
  lease: (() => void) | null = null;
  layout = false;
  full = false;
  acted = false;
  ids = new Set<string>();
  running?: Promise<void>;
  stateStamp: string;
  actionsStamp: string;
  private detach = detachMemo();
  private boardBadge = "";
  private readonly markerWrites = new AbortController();
  private readonly suppressedMarkers: SuppressedScreenSignals = new Map();
  private timing?: WorkTimingRecorder;
  private timingQueueStamp?: string;
  private timingActionsStamp?: string;
  constructor(model: ServiceModel, cfg: Bag, sid: string) {
    this.model = model;
    this.cfg = cfg;
    this.sid = sid;
    this.stateStamp = stamp(cfg.state);
    this.actionsStamp = stamp(join(dirname(cfg.state), "actions.jsonl"));
  }
  stop(sessionEnded = false) {
    this.retired = true;
    this.markerWrites.abort();
    if (sessionEnded) this.timing?.snapshot([], {}, Date.now(), true);
    this.timing?.gap();
    this.timing?.flush();
    this.lease?.();
    this.lease = null;
  }
  timingGap() {
    this.timing?.gap();
  }
  mark(layout = false, full = false, id?: string, acted = false) {
    this.layout ||= layout;
    this.full ||= full;
    this.acted ||= acted;
    if (id) this.ids.add(id);
    this.running ??= Promise.resolve().then(async () => {
      try {
        while (!this.retired && (this.layout || this.full || this.acted || this.ids.size)) {
          const layout = this.layout,
            full = this.full,
            ids = this.ids;
          this.layout = this.full = this.acted = false;
          this.ids = new Set();
          try {
            await this.step(layout, full, ids);
            this.damaged = null;
          } catch (e) {
            this.timingGap();
            if (!this.retired) log(this.cfg.name + ": " + e);
            if (!this.retired && e instanceof DamagedStateError) this.showDamage(e);
          }
        }
      } finally {
        this.running = undefined;
      }
    });
    return this.running;
  }
  private showDamage(e: DamagedStateError) {
    this.damaged = e;
    const info = summary(this.cfg, true);
    if (!equal(info, this.info)) {
      this.info = info;
      this.model.push({ patch: { summary: info as EffortSummary } });
    }
  }
  cached: typeof fetchPrs = async (...args) => {
    const [repos, re, days, marker, branches, cache, tix] = args;
    const key = JSON.stringify([
      [...repos].sort(),
      re,
      days,
      marker,
      [...(branches || [])].sort(),
      [...(tix || [])].sort(),
    ]);
    if (key !== this.wantKey) {
      this.want = args;
      this.wantKey = key;
      this.poked = true;
      this.model.wake();
    }
    if (cache && !this.polledAt) cache.pending = true;
    if (cache && this.polledAt) cache.at = this.polledAt / 1000;
    if (cache && this.pollError) cache.stale = this.pollError;
    return structuredClone(this.prs);
  };
  async poll() {
    if (!this.want) return;
    this.lastPoll = Date.now();
    this.poked = false;
    const [repos, re, days, marker, branches, , tix] = this.want;
    try {
      this.prs = await fetchPrs(repos, re, days, marker, branches, undefined, tix, this.memo);
      this.polledAt = Date.now();
      this.pollError = null;
    } catch (e) {
      this.pollError =
        "PRs from " +
        (this.polledAt ? Math.floor((Date.now() - this.polledAt) / 60000) + "m ago" : "never") +
        ": " +
        String(e).slice(0, 120);
    }
    if (!this.retired) void this.mark(false, true);
  }
  private async updateBoardBadge(d: Bag) {
    const board = d.blocks.find((b: Bag) => b.placed && b.wlabel?.startsWith("Board"));
    if (!board) return;
    const work = d.agent_blocks.filter((b: Bag) => b.state === "working").length;
    const blocked = d.agent_blocks.filter((b: Bag) => b.state === "blocked").length;
    const inbox = d.asks.length + d.merge.length + d.done.length;
    const label = "Board ⟳" + work + (blocked ? " ✋" + blocked : "") + (inbox ? " ✉" + inbox : "");
    if (label === this.boardBadge) return;
    try {
      await this.model.link.request("call", {
        method: "session.set_window_label",
        args: { session_id: this.sid, window_id: board.window, label },
      });
      this.boardBadge = label;
    } catch { /* A window can close while the Board updates. */ }
  }
  async step(layout: boolean, full: boolean, ids: Set<string>) {
    return withProjectResolution(() => this.resolvedStep(layout,full,ids), this.model.observedBlocks);
  }
  private async resolvedStep(layout: boolean, full: boolean, ids: Set<string>) {
    const cfg = this.cfg;
    if (!this.lease) {
      const held = await holdEngine(cfg, "serve");
      if (this.retired) {
        held?.();
        return;
      }
      this.lease = held;
    }
    const acts = !!this.lease;
    const prev = new Map(this.d?.blocks.map((b: Bag) => [b.id, b.done]));
    let bl: Bag[] = this.d?.blocks.map((b: Bag) => ({ ...b })) || [];
    const prevAt = this.d?.at;
    const fromLog = !!this.d && !layout && !full && !ids.size;
    const observations: ReturnType<typeof observeHostScreenSignals> = [];
    const samples: { at: number; ids?: string[] }[] = [];
    if (!fromLog) {
      if (!layout && this.d) {
        for (const id of ids) {
          const raw = await this.model.link.request("snap", { args: { sid: this.sid, only: id } });
          const [block] = projectBlocks({ ...raw, view: this.view }, cfg);
          const index = bl.findIndex((b) => b.id === id);
          if (!block || index < 0) {
            layout = true;
            break;
          }
          bl[index] = block;
          if (acts) {
            samples.push({ at: Date.now(), ids: [id] });
            observations.push(...observeHostScreenSignals(cfg, [block]));
          }
        }
      }
      if (layout || !this.d) {
        const raw = await this.model.link.request("snap", { args: { sid: this.sid } });
        this.view = raw.view || {};
        bl = projectBlocks(raw, cfg);
        if (acts) {
          samples.length = 0;
          if (completeTimingSnapshot(raw)) samples.push({ at: Date.now() });
          else this.timingGap();
          observations.push(...observeHostScreenSignals(cfg, bl));
        }
        full = true;
      }
      // Before the state file is read: a damaged one must not keep where its blocks were.
      this.blocks = bl;
      roles(cfg, bl);
    }
    if (this.retired) return;
    projectIdentity(cfg, bl);
    if (acts) await persistHostScreenSignals(cfg, observations, bl, this.suppressedMarkers, this.markerWrites.signal);
    if (this.retired) return;
    const screenSignals = acts ? "recorded" : "observe";
    const retryWork = this.retryWork;
    if (full || !this.d) this.retryWork = false;
    const state = full || !this.d ? undefined : loadState(cfg);
    const d =
      full || !this.d
        ? await collect(cfg, {
            sid: this.sid,
            blocks: bl,
            prs: this.cached, retryWork,
            writeSignals: acts, screenSignals,
            engine: acts ? "serve" : engineOf(cfg),
          })
        : patchBlocks(cfg, this.d, bl, state!, acts, screenSignals);
    if (this.retired) return;
    if (fromLog) d.at = prevAt;
    if (acts) {
      const queueStamp = JSON.stringify([this.stateStamp, this.actionsStamp]);
      if (samples.length || queueStamp !== this.timingQueueStamp) {
        try {
          this.timing ??= new WorkTimingRecorder(cfg);
          const observed = state ?? loadState(cfg);
          for (const { at, ids } of samples) {
            const blocks: Bag[] = ids ? d.blocks.filter((b: Bag) => ids.includes(b.id)) : d.blocks;
            this.timing.snapshot(blocks, observed, at, !ids);
          }
          if (queueStamp !== this.timingQueueStamp) {
            const log = this.actionsStamp === this.timingActionsStamp ? [] : actions(cfg, null);
            this.timing.queue(observed, log, Date.now());
            this.timingQueueStamp = queueStamp;
            this.timingActionsStamp = this.actionsStamp;
          }
        } catch {
          this.timingGap();
        }
      }
      if (fromLog) {
        autoNotify(cfg, d);
        await startDue(cfg, d.blocks, this.model.scheduleQueue);
      } else await autoAct(cfg, d, this.detach, full, this.model.scheduleQueue);
    }
    if (d.blocks.some((b: Bag) => b.role === "agent" && b.done && b.done !== prev.get(b.id))) {
      this.poked = true;
      this.model.wake();
    }
    d.engine = acts ? "serve" : engineOf(cfg);
    this.d = d;
    const next = await home(cfg, d);
    if (full) {
      try {
        this.problems = [
          ...(await doctor(cfg, this.model.sessionRows, bl, false)),
          ...(d.prs_stale ? [d.prs_stale] : []),
          ...(await leadProblems(cfg, loadState(cfg), bl)),
        ];
      } catch (e) {
        this.problems = ["doctor failed: " + String(e).slice(-200)];
      }
    }
    const info = await summary(cfg, true, d, this.problems);
    if (this.retired) return;
    this.page = this.model.publishBoard(next as EffortHome);
    this.checkoutLanes = structuredClone(boardCheckoutLanes(d));
    this.details = boardDetails(d, this.page, this.checkoutLanes);
    if (acts && layout) void this.updateBoardBadge(d);
    if (!equal(info, this.info)) {
      this.info = info;
      this.model.push({ patch: { summary: info as EffortSummary } });
    }
  }
}

export class ServiceModel {
  link: Link;
  push: (update: EngineUpdate) => void;
  lives = new Map<string, Live>();
  offline: Bag[] = [];
  plain: string[] = [];
  /** Rex's session list as last observed: doctor matches each effort to its session by id. */
  sessionRows: Bag[] = [];
  files: string | null = null;
  ready = false;
  closed = false;
  private timer?: NodeJS.Timeout;
  private busy?: Promise<void>;
  private again = false;
  private readonly boardEpoch = randomUUID();
  private readonly boards = new Map<string, EffortHome>();
  /** A plain session's last Board, answered while the next observation runs (no Live keeps one current). */
  private readonly plainBoards = staleWhileReading<{ home: EffortHome; details: BoardDetails | null }>();
  readonly scheduleQueue: QueueScheduler;
  constructor(link: Link, push: (update: EngineUpdate) => void, scheduleQueue: QueueScheduler = startStandaloneQueue) {
    this.link = link;
    this.push = push;
    this.scheduleQueue = scheduleQueue;
  }
  /** What project resolution needs of an effort's session: Rex is asked at most once, before its first Board. */
  readonly observedBlocks = (cfg: Bag): Bag[] | undefined => {
    if (!this.ready) return undefined;
    const session = effortSession(cfg, this.sessionRows);
    if (!session) return [];
    const live = this.lives.get(session.session_id);
    return live && (live.blocks ??= rawBlocks(live.sid, live.cfg));
  };
  publishBoard(next: EffortHome): EffortHome & { revision: BoardRevision } {
    const previous = this.boards.get(next.name) ?? null;
    const updates = patches(next.name, previous, next);
    // Even on a quiet Board, its next observation carries a watermark for a lost final patch.
    if (!updates.length && previous?.at !== next.at) updates.push({ effort: next.name, fields: { at: next.at } });
    const revision = (sequence: number): BoardRevision => ({
      host: next.host, epoch: this.boardEpoch, sequence, observedAt: next.at,
    });
    const base = previous?.revision?.sequence ?? 0;
    const snapshot = { ...next, revision: revision(base + updates.length) };
    this.boards.set(next.name, snapshot);
    updates.forEach((patch, index) => this.push({ patch: {
      ...patch, revision: revision(base + index + 1), ...("home" in patch ? { home: snapshot } : {}),
    } }));
    return snapshot;
  }
  resync() {
    this.files = null;
    for (const lv of this.lives.values()) {
      lv.timingGap();
      void lv.mark(true, true);
    }
    this.wake();
  }
  private async settleAbsentTiming(cfg: Bag, at: number) {
    try {
      if (!new WorkTimingRecorder(cfg).active()) return;
      const release = await holdEngine(cfg, "serve");
      if (!release) return;
      try {
        const timing = new WorkTimingRecorder(cfg);
        timing.snapshot([], {}, at, true);
        timing.flush();
      } finally { release(); }
    } catch {
      // An unavailable timing file cannot keep the host from publishing offline efforts.
    }
  }
  event(m: RexEvent) {
    const lv = m.session === undefined ? undefined : this.lives.get(m.session);
    if (["session_created", "session_destroyed", "session_label_changed"].includes(m.event) || (m.session && !lv)) {
      this.files = null;
      this.wake();
    }
    if (lv) {
      const layout = layoutEvents.has(m.event) || !m.block;
      void lv.mark(layout, layout || deepEvents.has(m.event), layout ? undefined : m.block);
    }
  }
  wake() {
    if (this.closed) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.busy = this.tick()
        .catch(log)
        .finally(() => {
          this.busy = undefined;
          if (!this.closed) {
            this.timer = setTimeout(() => this.wake(), this.again ? 0 : 1000);
            this.again = false;
          }
        });
    }, 0);
  }
  async tick() {
    if (!this.link.up) return;
    const files = configFiles().sort(),
      key = JSON.stringify([...files, ...projectFiles(), join(effortHome, "burst.json")].map((f) => [f, stamp(f)]));
    if (key !== this.files) {
      this.files = key;
      let sessions: Bag[];
      let observedSessions = false;
      try {
        const listed = (await this.link.request("call", { method: "session.list", args: {} })).sessions;
        sessions = listed || [];
        observedSessions = Array.isArray(listed) && listed.every(session =>
          engineRecord(session) && typeof session.session_id === "string" && typeof session.label === "string");
      } catch (e) {
        this.files = null;
        throw e;
      }
      if (this.closed) return;
      const cfgs = files.flatMap((f) => {
        try {
          return [loadConfig(f)];
        } catch {
          return [];
        }
      });
      const owners = sessionOwners(cfgs, sessions, observedSessions);
      const sessionsAt = Date.now();
      const liveIds = new Set(sessions.map(session => session.session_id));
      this.sessionRows = sessions;
      this.plain = sessions.filter((s) => !owners.has(s.session_id)).map((s) => s.label);
      const owned = new Set(owners.values());
      this.offline = cfgs.filter((c) => !owned.has(c));
      const live = new Map<string, Live>();
      for (const s of sessions) {
        const cfg = owners.get(s.session_id);
        if (!cfg) continue;
        let lv = this.lives.get(s.session_id);
        if (!lv || !equal(cfg, lv.cfg)) {
          lv?.stop();
          lv = new Live(this, cfg, s.session_id);
          void lv.mark(true, true);
        } else void lv.mark(false, true); // includes changed global burst settings
        live.set(s.session_id, lv);
      }
      for (const [sid, lv] of this.lives)
        if (!live.has(sid)) {
          lv.stop(observedSessions && !liveIds.has(sid));
          const closed = this.offline.find((cfg) => cfg.name === lv.cfg.name);
          let boardRevision: BoardRevision | undefined;
          if (closed) {
            try { boardRevision = this.publishBoard(closedHome(closed) as EffortHome).revision; }
            catch (error) { log(error); } // A closed effort with unreadable settings cannot block service reconciliation.
          }
          this.push({ patch: { summary: summary(lv.cfg, false) as EffortSummary, ...(boardRevision ? { boardRevision } : {}) } });
        }
      this.lives = live;
      this.ready = true;
      if (observedSessions) for (const cfg of this.offline) await this.settleAbsentTiming(cfg, sessionsAt);
    }
    for (const lv of this.lives.values()) {
      const st = stamp(lv.cfg.state),
        ac = stamp(join(dirname(lv.cfg.state), "actions.jsonl"));
      if (st !== lv.stateStamp) {
        lv.stateStamp = st;
        void lv.mark(false, true);
      }
      if (ac !== lv.actionsStamp) {
        lv.actionsStamp = ac;
        void lv.mark(false, false, undefined, true);
      }
      const now = Date.now();
      if (now - lv.lastLayout >= lv.cfg.interval * 1000) {
        lv.lastLayout = now;
        void lv.mark(true, true);
      }
      if (lv.want && (lv.poked || now - lv.lastPoll >= lv.cfg.pr_poll_seconds * 1000)) await lv.poll();
    }
  }
  private find(name: string) {
    return [...this.lives.values()].find((lv) => [lv.cfg.name, lv.cfg.session, lv.sid].includes(name));
  }
  private async configuredBoard(effort: string): Promise<{ home: EffortHome; details: BoardDetails | null } | undefined> {
    let live = this.find(effort);
    while (live) {
      if (!live.page) await live.running;
      const current = this.find(effort);
      if (current === live) {
        if (live.damaged) throw live.damaged;
        if (!live.page) throw new Error(effort + ": no board yet");
        return { home: live.page, details: live.details };
      }
      live = current;
    }
    const closed = this.offline.find((cfg) => [cfg.name, cfg.session].includes(effort));
    if (closed) return { home: this.publishBoard(closedHome(closed) as EffortHome), details: null };
  }
  private plainBoard(cfg: Bag): Promise<{ home: EffortHome; details: BoardDetails | null }> {
    // Plain sessions have no Live to serialize captures. Two clients can share one observation and its revision, and
    // within the effort's `interval` (a Live effort's own recompute period) a later client gets the last observation at
    // once: the new one reaches it as Board patches. An older observation is collected again before it is answered.
    return this.plainBoards(cfg.name, async () => {
      const { sid } = await this.link.request("snap", { args: { name: cfg.session } });
      if (!sid) throw Error("no Rex session named " + cfg.session);
      const raw = await this.link.request("snap", { args: { sid } });
      const data = await collect(cfg, { sid, blocks: projectBlocks(raw, cfg) });
      const snapshot = await home(cfg, data);
      // Configured ownership may have changed while the asynchronous plain observation was in flight.
      const configured = await this.configuredBoard(cfg.name);
      if (configured) return configured;
      const published = this.publishBoard(snapshot as EffortHome);
      return { home: published, details: boardDetails(data, published) };
    }, Number(cfg.interval) * 1000 || 45_000);
  }
  async boardAction(request: Extract<EngineRequest, { op: "board.focus" | "board.itemAction" | "board.kickoff" }>) {
    const live = this.find(request.params.effort);
    if (!this.link.up || !live?.d) throw Error("No live Board for that effort.");
    const { op, params } = request;
    if (op === "board.focus") {
      const block = live.d.blocks.find((b: Bag) => b.id === params.block);
      if (!block) throw Error("The selected block is absent from this effort.");
      jump(live.sid, block);
    } else if (op === "board.kickoff") {
      const block = live.d.agent_blocks.find((b: Bag) => b.id === params.block && b.role === "orchestrator");
      if (!block) throw Error("The orchestrator changed. Select the current block before kicking off.");
      sendKickoff(live.cfg, block, params.ticket);
    } else {
      if (params.reply !== undefined && params.kind !== "ask") throw Error("Only a question can receive a reply.");
      const rows = params.kind === "ask" ? live.d.asks : live.d.done;
      const prior = rows.find((b: Bag) => b.id === params.block);
      const text = (b: Bag) => params.kind === "ask" ? b.question : b.done;
      const matchesSelection = (b: Bag) => {
        if (params.kind === "ask" && params.expected === boardQuestionKey(b)) return true;
        // Existing clients identify recorded signals by timestamp and terminal-only questions by text.
        const legacy = b.signal?.action === params.kind ? b.signal.at : text(b);
        return params.expected === legacy;
      };
      const changed = () => Error("The inbox item changed. Select the current item and try again.");
      if (!prior || !matchesSelection(prior)) throw changed();
      const cfg = live.cfg;
      const release = (await acquireLock(workLockPath(cfg, params.block)))!;
      try {
        const raw = await this.link.request("snap", { args: { sid: live.sid, only: params.block } });
        if (live.retired || !this.link.up || live.cfg !== cfg || this.find(params.effort) !== live) throw changed();
        const block = projectBlocks({ ...raw, view: live.view }, cfg).find(b => b.id === params.block);
        const st = loadState(cfg);
        if (!block || successor(st, params.block) !== params.block) throw changed();
        const current = currentBoardItem(cfg, block, prior, st, params.kind, live.lease ? "recorded" : "observe");
        if (!current || !matchesSelection(current) || text(current) !== text(prior)) throw changed();
        itemAction(cfg, current, params.kind, params.reply);
      } finally {
        release();
      }
      void live.mark(false, false, params.block, true);
    }
    return { ok: true } as const;
  }
  async finalHandoff(effort: string) {
    const { handoffSnapshot } = await import("./handoffSnapshot.ts");
    return handoffSnapshot(effort, async () => {
      if (!this.link.up) return this.sessionRows;
      const rows = await sessionInventory(this.link.request.bind(this.link));
      if (rows.some(row => typeof row.label !== "string")) throw Error("Invalid Rex session inventory");
      return rows;
    });
  }
  async query(q: Bag): Promise<unknown> {
    switch (q.op) {
      case "ping":
        return {
          link: this.link.up,
          engine: [...this.lives.values()]
            .filter((l) => l.lease)
            .map((l) => l.cfg.name)
            .sort(),
          runtime: "typescript",
          implementation: "effort-node",
          build: engineBuild,
          protocol: connectionCapabilities(),
          pid: process.pid,
        };
      case "call":
      case "block":
      case "screen":
      case "snap": {
        const args = q.args ?? {};
        if (q.op === "snap") return this.link.request("snap", { args });
        if ((q.op === "block" || q.op === "screen") && !q.block) throw Error("missing block");
        if (q.op === "screen") return this.link.request("screen", { block: q.block, bytes: Number(q.bytes) || 65536 });
        if (!q.method) throw Error("missing method");
        return this.link.request(q.op, { args, method: q.method, ...(q.op === "block" ? { block: q.block } : {}) });
      }
      case "linear-credential-changed":
        await Promise.all([...this.lives.values()].map(lv => lv.running));
        retryLinearCredentialAccess();
        clearLinearCaches();
        await Promise.all([...this.lives.values()].map(lv => lv.mark(false, true)));
        return { ok: true };
      case "poll":
        for (const lv of this.lives.values())
          if (!q.effort || [lv.cfg.name, lv.cfg.session].includes(q.effort)) {
            lv.poked = true;
            if (q.effort) lv.retryWork = true;
          }
        this.wake();
        return { ok: true };
      case "portfolio.programs": return portfolioPrograms(this.link.request.bind(this.link));
      case "portfolio":
      case "board":
      case "board.details": {
        const deadline = Date.now() + 15000;
        while (!this.ready && !this.closed && Date.now() < deadline) await delay(30);
        if (!this.ready) throw new Error("Rex sessions unavailable");
        if (q.op !== "portfolio") {
          const configured = await this.configuredBoard(q.effort);
          const snapshot = configured ?? await this.plainBoard(loadConfig(q.effort, { allowPath: q.op === "board" }));
          if (q.op === "board") return snapshot.home;
          if (snapshot.details) {
            const details = q.includeBlockStatus ? snapshot.details : withoutBlockStatus(snapshot.details);
            const live = q.expanded?.length ? this.find(q.effort) : null;
            return live ? { ...details, checkoutTree: checkoutTree(live.checkoutLanes, new Set<string>(q.expanded)) } : details;
          }
          throw Error("no Rex session named " + snapshot.home.session);
        }
        const out: [string, Bag][] = [];
        for (const lv of this.lives.values()) {
          if (!lv.info) await lv.running;
          out.push([lv.cfg._path, lv.info || (await summary(lv.cfg, true))]);
        }
        return withProjectResolution(() => {
          for (const cfg of this.offline)
            out.push([cfg._path, summary(cfg, false, undefined, doctor(cfg, this.sessionRows, [], false))]);
          return [
            ...out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, s]) => s),
            ...this.plain.map((label) => summary(plainSessionConfig(label), true)),
          ];
        }, this.observedBlocks);
      }
      case "board.prDetails": {
        const live = this.find(q.effort);
        const pr = live?.details?.prs.find(p => p.repo === q.repo && p.n === q.n);
        if (!live || !pr) throw Error("That pull request is absent from the observed Board.");
        return boardPrDetails(live.cfg, pr);
      }
      case "board.recordingHistory": {
        const live = this.find(q.effort);
        if (!live?.d) throw Error("No live Board for that effort.");
        return recordingHistory(live.cfg, live.d, block => this.link.request("screen", { block, bytes: 65536 }));
      }
      case "handoff": {
        const cfg = loadConfig(q.effort),
          lv = this.find(cfg.name);
        if (!this.link.up || this.offline.some((c) => c._path === cfg._path)) return handoff(cfg, false);
        if (lv?.d) return handoff(cfg, true, lv.d);
        const { sid } = await this.link.request("snap", { args: { name: sessionRef(cfg) } });
        if (!sid) return handoff(cfg, false);
        const raw = await this.link.request("snap", { args: { sid } });
        const data = await collect(cfg, { sid, blocks: projectBlocks(raw, cfg) });
        return handoff(cfg, true, data);
      }
      case "archived.inventory": {
        const cfg = loadConfig(q.effort, { allowPath: false });
        const read = this.link.request.bind(this.link);
        const session = effortSession(cfg, await sessionInventory(read))?.session_id ?? null;
        const blocks = session ? await blockInventory(read, session) : [];
        return { session, observedAt: new Date().toISOString(), rows: archived(cfg, new Set(blocks.map(b => b.block_id))) };
      }
      case "archived": {
        const cfg = loadConfig(q.effort),
          live = this.find(cfg.name);
        if (live?.d) return archived(cfg, new Set<string>(live.d.blocks.map((b: Bag) => b.id)));
        if (!this.link.up) return archived(cfg);
        const { sid } = await this.link.request("snap", { args: { name: sessionRef(cfg) } });
        const ids = sid
          ? (await this.link.request("call", { method: "session.list_blocks", args: { session_id: sid } })).blocks
          : [];
        return archived(cfg, new Set<string>((ids || []).map((b: Bag) => b.block_id)));
      }
      default:
        throw new Error("unknown op '" + q.op + "'");
    }
  }
  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    for (const lv of this.lives.values()) lv.stop();
    await this.busy;
    await Promise.all([...this.lives.values()].map((lv) => lv.running));
  }
}

async function relay({ socket, buffered }: EngineConnection) {
  try {
    if (buffered) process.stdout.write(buffered);
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.once("end", resolve);
      socket.once("close", resolve);
      socket.pipe(process.stdout, { end: false });
      process.stdin.pipe(socket);
      socket.resume();
    });
  } finally {
    process.stdin.unpipe(socket);
    process.stdin.pause();
    socket.destroy();
  }
}

/** Time an undrained host gives its own shutdown, such as telemetry, before it ends the process. */
const UNDRAINED_EXIT_MS = 5_000;

export async function serveCommand(args: string[]) {
  if (args.includes("--install") || args.includes("--uninstall")) {
    return console.log(manageLaunchAgent(args.includes("--uninstall"), false));
  }
  delete process.env.REX_BLOCK;
  delete process.env.REX_SESSION;
  if (args.includes("--connect") || args.includes("--connect-only")) {
    const connection = await openEngineConnection({ mode: args.includes("--connect-only") ? "connect-only" : "start-if-needed", target: "local" });
    if (!connection) throw Error("No local Effort engine is listening. Run rex-effort-engine serve --daemon to start it.");
    return relay(connection);
  }
  mkdirSync(stateDir, { recursive: true });
  const daemon = args.includes("--daemon");
  const owned = await awaitServeLease({
    // A plain `serve` is a client of a running owner; a daemon waits as a standby until it can own the engine.
    instead: daemon ? undefined : () => openEngineConnection({ mode: "connect-only", target: "local" }),
    acquire: () => acquireLock(serveLockPath, true),
    giveUp: () => daemon && process.env.REX_EFFORT_CONNECT_DAEMON === "1",
    ownerAnswers: socketAccepts,
    recover: heldSince => recoverStaleOwner({ heldSince }),
  });
  if (!owned) return;
  if ("instead" in owned) return relay(owned.instead);
  const toolPath = ownerPath(process.env.PATH);
  if (toolPath !== undefined) process.env.PATH = toolPath;
  const { lease } = owned;
  recordServeOwner("starting");
  const writers = new Set<Callback>(),
    sockets = new Set<Socket>();
  const push = (msg: EngineUpdate): EnginePush => ({ ...msg, version: ENGINE_PROTOCOL_VERSION });
  const broadcast = (msg: EngineUpdate) => {
    const message = push(msg);
    for (const write of writers) write(message);
  };
  let model: ServiceModel;
  const link = new Link(
    (e) => {
      broadcast({ event: e });
      model.event(e);
    },
    (up) => {
      broadcast(state(up));
      if (up) model.resync();
    },
  );
  const bursts = hostBurstWorkers(() => {
    if (link.up) for (const live of model.lives.values())
      if (live.lease) void live.mark(false, false, undefined, true);
  }, log);
  model = new ServiceModel(link, broadcast, bursts.schedule);
  const delivery = hostDelivery(link);
  const history = createTerminalHistoryReader();
  const diagnostics = createDesktopDiagnosticsReceiver();
  // A destroyed socket need not end its reader, so shutdown waits on open diagnostic channels, not on client sessions.
  const diagnosticChannels = new Set<ReturnType<typeof diagnostics.connect>>();
  const diffWorker = new URL("./blockDiffOperation.ts", import.meta.url);
  const blockDiff = createBlockDiffOperation((params, signal) =>
    runWorkflowInWorker<"block.diff", PreparedBlockDiff>(diffWorker, "block.diff", params, { signal }));
  const terminalLive = createTerminalLive(block => broadcast({ event: { event: "effort.terminal_live_changed", block } }));
  const signalEntry = new URL("./signalWorkflow.ts", import.meta.url);
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const stop = () => finish();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  async function captureBurstSession(session: string) {
    // Leave time for the existing direct reads if this link stalls during preflight.
    const until = Date.now() + 1_500;
    const snap = (args: Bag) => link.request("snap", { args }, Math.max(1, until - Date.now()));
    const sid: unknown = session.startsWith("session:") ? session : (await snap({ name: session }))?.sid;
    if (typeof sid !== "string" || !sid) return;
    const raw = await snap({ sid });
    if (engineRecord(raw) && completeTimingSnapshot(raw)) return { sid, raw };
  }
  async function lookupOperation(effort: string, requestId: string) {
    const receipt = await lookupBurstOperation(effort, requestId);
    if (!receipt || receipt.result.phase !== "uncertain") return receipt;
    const { block, session } = receipt.resources ?? {};
    if (!block || !session) return receipt;
    try {
      if (!link.up) throw Error("Rex link down");
      const snapshot = await link.request("snap", { args: { sid: session, only: block, metadata_only: true } });
      const rows = snapshot.blocks;
      // Rex encodes an empty Lua table as an object.
      const blocks = Array.isArray(rows) ? rows
        : rows && typeof rows === "object" && !Object.keys(rows).length ? [] : null;
      if (!blocks) throw Error("Invalid Rex block list");
      const present = blocks.some((entry: Bag) => entry.block?.block_id === block);
      return { ...receipt, evidence: { rexBlock: present ? "present" : "absent" } };
    } catch {
      return { ...receipt, evidence: { rexBlock: "unavailable" } };
    }
  }
  async function client(input: Readable, output: Writable, socket?: Socket) {
    const disconnected = new AbortController();
    const cancel = () => disconnected.abort();
    input.once("end", cancel);
    input.once("close", cancel);
    const write = (m: Bag) => {
      if (output.destroyed || output.writableEnded) return;
      if (output.writableLength > 16 * 1024 * 1024) {
        if (socket) socket.destroy();
        else finish();
        return;
      }
      output.write(JSON.stringify(m) + "\n");
    };
    let diagnosticConnection: ReturnType<typeof diagnostics.connect> | undefined;
    let transcript: ReturnType<typeof createTranscriptConnection> | undefined;
    const transcriptConnection = () => transcript ??= createTranscriptConnection(target =>
      write(push({ event: { event: "transcript.changed", ...target } })));
    async function answer(q: Record<string, unknown>) {
      if (!Object.hasOwn(q, "version")) {
        try {
          write({ id: q.id ?? null, result: (await model.query(q)) ?? null });
        } catch (error) {
          write({ id: q.id ?? null, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const id = engineRequestId(q.id) ? q.id : null;
      try {
        const request = validateEngineRequest(q);
        // Diagnostics carry telemetry for the calling operation. Tracing the receiver would record itself.
        if (request.op === "diagnostics.incidents.read" || request.op === "diagnostics.incidents.record"
          || request.op === "diagnostics.burst.confirmation" || request.op === "diagnostics.trace.begin"
          || request.op === "diagnostics.trace.end") {
          if (!diagnosticConnection) diagnosticChannels.add(diagnosticConnection = diagnostics.connect());
          const result = await diagnosticConnection.request(request.op, request.params);
          write({ version: ENGINE_PROTOCOL_VERSION, id: request.id, result } satisfies EngineReply);
          return;
        }
        const result = await withAudience(request.audience, () => traceOperation("host", request.op, (): Promise<unknown> => {
          switch (request.op) {
            case "effort.create":
            case "effort.init":
            case "project.lead.open":
              return runWorkflowInWorker(new URL("./provisioningOperations.ts", import.meta.url), request.op, request.params, {
                pool: "provisioning", timeoutMs: PROVISIONING_TIMEOUT_MS,
              });
            // A short config write behind the same durable receipts: it never waits for a launch, and a lost caller
            // does not cancel it.
            case "effort.project.assign":
              return runWorkflowInWorker(new URL("./provisioningOperations.ts", import.meta.url), request.op, request.params,
                { pool: "configuration" });
            case "project.folders": return projectFolders(request.params);
            case "project.git":
              return runWorkflowInWorker(new URL("./provisioningOperations.ts", import.meta.url), request.op, request.params,
                { pool: "configuration" });
            case "provisioning.lookup":
            case "project.inspect":
            case "effort.project.inspect":
            case "project.provider":
            case "project.lead.binding":
            case "provisioning.resume":
              return runWorkflowInWorker(new URL("./provisioningOperations.ts", import.meta.url), request.op, request.params,
                { pool: "configuration", signal: disconnected.signal });
            case "burst.check": return checkBurstInWorker(request.params, undefined, captureBurstSession);
            case "burst.create": return bursts.create(request.params);
            case "burst.cli.resolve":
              return runWorkflowInWorker(new URL("./burstCliScope.ts", import.meta.url), request.op, request.params,
                { signal: disconnected.signal });
            // This relay is the owner-only local transport. Browser and remote routes do not expose these operations.
            case "burst.caller.resolve": {
              const selection = callerBurstResolveInput(request.params, { local: true });
              return runWorkflowInWorker(new URL("./burstCliScope.ts", import.meta.url), "burst.cli.resolve", selection,
                { signal: disconnected.signal }).then(result => callerBurstSelection(result, request.params.caller.cwd));
            }
            case "burst.cli.check":
            case "burst.caller.check": {
              const callerAware = request.op === "burst.caller.check";
              const params = callerAware ? callerBurstCheckInput(request.params, { local: true }) : request.params;
              return checkBurstInWorker(params, undefined, captureBurstSession, callerAware);
            }
            case "burst.cli.create":
            case "burst.caller.create": {
              const callerAware = request.op === "burst.caller.create";
              const params = callerAware ? callerBurstCreateInput(request.params, { local: true }) : request.params;
              return bursts.create(params, (kind, text) => write({
                version: ENGINE_PROTOCOL_VERSION, id: request.id, progress: { kind, text },
              }), callerAware);
            }
            case "board.focus":
            case "board.itemAction":
            case "board.kickoff": return model.boardAction(request);
            case "terminal.history": return history.query(request.params);
            case "transcript.resolve": return resolveDesktopTranscript(request.params.block);
            case "transcript.slice":
            case "transcript.image":
            case "transcript.session": return transcriptConnection().read(request.op, request.params);
            case "terminal.live": return terminalLive.live(request.params.block);
            case "terminal.approve": return approveTerminal(request.params, terminalLive.approve, disconnected.signal);
            case "terminal.attach": return authorizeTerminalAttach(request.params, true, disconnected.signal);
            case "terminal.resolve":
            case "terminal.capture":
            case "terminal.key":
            case "terminal.answer":
            case "terminal.place":
            case "terminal.detach":
            case "terminal.reopen":
            case "port.lease":
            case "service.start":
              return runWorkflowInWorker(new URL("./terminalOperations.ts", import.meta.url), request.op, request.params, {
                timeoutMs: request.op === "terminal.reopen" ? 120_000 : 30_000,
              });
            case "operation.lookup": return lookupOperation(request.params.effort, request.params.requestId);
            case "window.run.lookup": return lookupRunWindow(request.params);
            case "window.run":
              return runWorkflowInWorker(new URL("./runWindow.ts", import.meta.url), request.op, request.params, {
                signal: disconnected.signal,
              }).then(result => {
                if (result.status === "done") {
                  const event = { event: "window_created", session: result.value.session, block: result.value.block };
                  model.event(event);
                  broadcast({ event });
                }
                return result;
              });
            case "harness.commands":
            case "harness.models":
            case "harness.profileModels":
            case "harness.catalog":
              return import("./harnessReads.ts").then(({ discoverHarness }) =>
                discoverHarness(request, block => model.query({ op: "block", block, method: "process" })));
            case "block.diff": return blockDiff(request.params, disconnected.signal);
            case "handoff.snapshot": return model.finalHandoff(request.params.effort);
            case "archived.screen": return archivedScreen(stateDir, request.params.block);
            case "archived.report":
              if (!socket || request.audience !== "app")
                throw new EngineError("unsupported_operation", "Archived report reads require the private app connection");
              return readArchivedReport(request.params, disconnected.signal);
            case "setup.skills":
            case "effort.diagnosis":
              return runWorkflowInWorker(new URL("./localOperations.ts", import.meta.url), request.op, request.params);
            case "hosts.connections.read":
              return Promise.resolve(connectionOwner().read());
            case "hosts.connections.lookup":
              return Promise.resolve(connectionOwner().lookup(request.params));
            case "hosts.connections.edit":
              return runWorkflowInWorker(new URL("./localOperations.ts", import.meta.url), request.op, request.params, {
                pool: "configuration", lane: "connection-edits",
              }).then(result => {
                // A failed acknowledgement can follow an already visible rename.
                if (result.status === "ambiguous" || (result.status === "known" && result.receipt.outcome === "committed"))
                  broadcast({ event: { event: "effort.config_changed" } });
                return result;
              });
            case "hosts.routes.set":
              // Once dispatched, a lost transport must not cancel a committed change.
              return runWorkflowInWorker(new URL("./localOperations.ts", import.meta.url), request.op, request.params, {
                pool: "configuration",
              });
            case "prompt.read":
            case "prompt.write":
            case "notes.append":
              // Once dispatched, a lost transport must not cancel a committed change. Quick saves of one field each
              // land, in the order they were made.
              return runWorkflowInWorker(new URL("./configEdits.ts", import.meta.url), request.op, request.params, {
                pool: "configuration", lane: "configuration-edits",
              });
            case "settings.editor.set":
            case "settings.editor.patch":
            case "settings.editor.unset":
            case "settings.set":
            case "settings.patch":
            case "settings.unset":
            case "project.config.update":
              // Every client is told, so a Settings page or Project setup open elsewhere shows the saved value rather
              // than the one it loaded, and a field being edited there can say the value changed (EFT-290, EFT-307).
              return runWorkflowInWorker(new URL("./configEdits.ts", import.meta.url), request.op, request.params, {
                pool: "configuration", lane: "configuration-edits",
              }).then(result => {
                broadcast({ event: { event: "effort.config_changed" } });
                return result;
              });
            case "caller.resolve":
            case "profiles":
            case "settings":
            case "settings.global":
            case "project.config":
            case "notes":
              return runWorkflowInWorker(new URL("./configReads.ts", import.meta.url), request.op, request.params, {
                signal: disconnected.signal, pool: "configuration",
              });
            case "checkout.touched":
              return runWorkflowInWorker(new URL("./checkoutOperations.ts", import.meta.url), request.op, request.params, {
                pool: "hook", timeoutMs: 6000, onBusy: () => ({ status: "use-local" }),
              });
            case "pr.open":
            case "pr.checks":
            case "pr.status":
            case "proof.post":
            case "proof.scope":
            case "recorder.request":
            case "recorder.answer":
            case "recorder.lookup":
              return runWorkflowInWorker(new URL("./finishOperations.ts", import.meta.url), request.op, request.params, {
                pool: "delivery", timeoutMs: request.op === "pr.open" ? PR_OPEN_TIMEOUT_MS : FINISH_OPERATION_TIMEOUT_MS,
                env: finishWorkerEnvironment(),
              });
            case "block.send": return delivery.app(request.params, disconnected.signal);
            case "block.sendLocal": return delivery.local(request.params, disconnected.signal);
            case "signal.wait":
              return runWorkflowInWorker(signalEntry, request.op, request.params, {
                signal: disconnected.signal, pool: "wait",
                timeoutMs: Math.min(2_147_480_000, Math.max(0, request.params.timeout) * 1000 + 7_000),
              });
            case "signal.ask":
            case "signal.done":
              return runWorkflowInWorker(signalEntry, request.op, request.params, { signal: disconnected.signal, timeoutMs: 120_000 });
            case "queue.start": return bursts.manualQueue(request.params);
            case "kickoff.read":
            case "kickoff.ack":
              return runWorkflowInWorker(new URL("./kickoffOperations.ts", import.meta.url), request.op, request.params,
                { signal: request.op === "kickoff.read" ? disconnected.signal : undefined });
            case "verdict.select":
            case "queue.defer.select":
            case "queue.list":
              return runWorkflowInWorker(new URL("./reviewCommands.ts", import.meta.url), request.op, request.params,
                { signal: disconnected.signal });
            case "upkeep.preview":
            case "upkeep.apply":
              return runWorkflowInWorker(new URL("./upkeepOperation.ts", import.meta.url), request.op, request.params, { timeoutMs: UPKEEP_TIMEOUT_MS });
            case "checkout.action":
            case "checkout.run":
            case "switch.check":
            case "switch.harness": {
              const command = request.op === "checkout.run" ? request.params.request.command
                : request.op === "checkout.action" ? request.params.action : undefined;
              return runWorkflowInWorker(new URL("./advancedOperations.ts", import.meta.url), request.op, request.params, {
                // A fork can wait for a checkpoint even when --ask-writer was not supplied.
                pool: command === "fork" ? "fork" : undefined,
                timeoutMs: advancedWorkflowTimeout(request.op, command).workerMs,
                signal: disconnected.signal,
              });
            }
            default:
              if (checkoutOperation(request))
                return runWorkflowInWorker(new URL("./checkoutOperations.ts", import.meta.url), request.op, request.params);
              if (isReviewOperation(request.op))
                return runWorkflowInWorker(new URL("./reviewCommands.ts", import.meta.url), request.op, request.params as ReviewRequest["params"]);
              return model.query({ ...request.params, op: request.op });
          }
        }, request.traceparent));
        write({ version: ENGINE_PROTOCOL_VERSION, id: request.id, result: result ?? null } satisfies EngineReply);
      } catch (error) {
        write({
          version: ENGINE_PROTOCOL_VERSION,
          id,
          code: engineRejection(error instanceof EngineError ? error.code : null),
          error: error instanceof Error ? error.message : String(error),
        } satisfies EngineReply);
      }
    }
    const requests = new Set<Promise<void>>();
    writers.add(write);
    write(push(state(link.up)));
    try {
      for await (const line of createInterface({ input, crlfDelay: Infinity })) {
        let q: unknown;
        try {
          q = JSON.parse(line);
        } catch {
          write({ error: "not JSON" });
          continue;
        }
        if (!engineRecord(q)) continue;
        const task = answer(q);
        requests.add(task);
        void task.finally(() => requests.delete(task));
        if (requests.size >= 64) await Promise.race(requests);
      }
      await Promise.all(requests);
    } catch (e) {
      if (!socket?.destroyed) log(e);
    } finally {
      cancel();
      input.removeListener("end", cancel);
      input.removeListener("close", cancel);
      writers.delete(write);
      transcript?.close();
      socket?.end();
      if (diagnosticConnection) {
        diagnosticChannels.delete(diagnosticConnection);
        await diagnosticConnection.close();
      }
    }
  }
  const srv = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    void client(socket, socket, socket);
  });
  const path = serveSocketPath;
  let bound = false;
  try {
    const prior = lstatSync(path, { throwIfNoEntry: false });
    if (prior) {
      if (!prior.isSocket() || prior.uid !== process.getuid?.()) throw new Error("Cannot replace " + path);
      unlinkSync(path);
    }
    const mask = process.umask(0o177);
    try {
      await new Promise<void>((resolve, reject) => {
        srv.once("error", reject);
        srv.listen(path, () => {
          srv.removeListener("error", reject);
          resolve();
        });
      });
      bound = true;
    } finally {
      process.umask(mask);
    }
    chmodSync(path, 0o600);
    recordServeOwner("listening");
    srv.on("error", (e) => {
      log(e);
      finish();
    });
    for (const file of configFiles()) {
      try { bursts.recover(loadConfig(file)); } catch (error) { log(error); }
    }
    link.start();
    model.wake();
    if (!daemon) void client(process.stdin, process.stdout).finally(finish);
    await done;
  } finally {
    recordServeOwner("stopping");
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGINT", stop);
    const workersStopped = Promise.all([bursts.stop(), stopWorkflowWorkers(), delivery.stop(), history.close().then(() => true)]);
    for (const socket of sockets) socket.destroy();
    if (bound) await new Promise<void>((resolve) => srv.close(() => resolve()));
    const [, , drained] = await Promise.all([model.close(), link.close(), workersStopped,
      Promise.all([...diagnosticChannels].map(channel => channel.close()))]);
    if (drained.every(Boolean)) lease();
    // An undrained host keeps its lease until process exit, so the process must exit: it no longer has a socket, and
    // anything left holding the event loop would otherwise keep every client from reaching or starting an engine.
    else setTimeout(() => process.exit(), UNDRAINED_EXIT_MS).unref();
    if (!daemon) process.stdin.pause();
  }
}
