import type { BoardPatch, BoardRevision, EffortHome, EffortSummary } from "../shared/effort.ts";
import { randomUUID } from "node:crypto";
import {
  ENGINE_PROTOCOL_VERSION, engineCapabilities, engineRecord, engineRejection, engineRequestId, EngineError,
  rexEvent, validateEngineRequest, type EngineReply, type EnginePush, type EngineUpdate, type RexEvent,
} from "../shared/engineProtocol.ts";
import { lookupBurstOperation } from "./burstReceipts.ts";
import { hostBurstWorkers } from "./burstCreateWorker.ts";
import { runWorkflowInWorker, stopWorkflowWorkers } from "./workflowWorker.ts";
import { createTerminalHistoryReader } from "./terminalHistoryWorker.ts";
import { checkoutOperation } from "./checkoutOperations.ts";
import { FINISH_OPERATION_TIMEOUT_MS, PR_OPEN_TIMEOUT_MS } from "../shared/finishOperations.ts";
import { hostDelivery } from "./hostDelivery.ts";
import { isReviewOperation, type ReviewRequest } from "../shared/reviewActions.ts";
import { advancedWorkflowTimeout } from "../shared/advancedWorkflow.ts";
import { UPKEEP_TIMEOUT_MS } from "./upkeepOperation.ts";
import { finishWorkerEnvironment } from "./workflowEnvironment.ts";
import { startStandaloneQueue, type QueueScheduler } from "./queue.ts";
import { checkBurstInWorker } from "./burstCheckWorker.ts";
import { traceOperation } from "../node/telemetry.ts";
import { retryLinearCredentialAccess } from "../node/linearCredential.ts";
import { clearLinearCaches } from "./tickets.ts";
import { projectFiles, projectIdentity, withProjectResolution } from "./projectConfig.ts";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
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
import { createConnection, createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as equal } from "node:util";
import type { Readable, Writable } from "node:stream";
import {
  acquireLock,
  actions,
  configFiles,
  effortHome,
  engineOf,
  loadConfig,
  loadState,
  projectBlocks,
  root,
  run,
  serveLockPath,
  serveSocketPath,
  stateDir,
  type Bag,
} from "./core.ts";
import {
  archived,
  closedHome,
  collect,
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

const log = (e: unknown) => console.error("rex-effort serve: " + String(e).slice(-350));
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
      const paths = { fifo, snap: join(root, "rex_effort/snap.lua") };
      child = this.proc = spawn(
        "rex",
        ["do", "--all", join(root, "rex_effort/link.lua"), "--args", JSON.stringify(paths)],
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
  page: Bag | null = null;
  info: Bag | null = null;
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
          } catch (e) {
            this.timingGap();
            if (!this.retired) log(this.cfg.name + ": " + e);
          }
        }
      } finally {
        this.running = undefined;
      }
    });
    return this.running;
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
  async step(layout: boolean, full: boolean, ids: Set<string>) {
    return withProjectResolution(() => this.resolvedStep(layout,full,ids));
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
          ...(await doctor(cfg, this.model.labels(), bl, false)),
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
  files: string | null = null;
  ready = false;
  closed = false;
  private timer?: NodeJS.Timeout;
  private busy?: Promise<void>;
  private again = false;
  private readonly boardEpoch = randomUUID();
  private readonly boards = new Map<string, EffortHome>();
  private readonly readingPlainBoards = new Map<string, Promise<EffortHome>>();
  readonly scheduleQueue: QueueScheduler;
  constructor(link: Link, push: (update: EngineUpdate) => void, scheduleQueue: QueueScheduler = startStandaloneQueue) {
    this.link = link;
    this.push = push;
    this.scheduleQueue = scheduleQueue;
  }
  publishBoard(next: EffortHome): EffortHome {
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
  labels() {
    return new Set<string>([...this.plain, ...Array.from(this.lives.values(), (lv) => lv.cfg.session as string)]);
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
      const byLabel = new Map(cfgs.map((c) => [c.session, c]));
      const sessionsAt = Date.now();
      const liveIds = new Set(sessions.map(session => session.session_id));
      this.plain = sessions.filter((s) => !byLabel.has(s.label)).map((s) => s.label);
      const labels = new Set(sessions.map((s) => s.label));
      this.offline = cfgs.filter((c) => !labels.has(c.session));
      const live = new Map<string, Live>();
      for (const s of sessions) {
        const cfg = byLabel.get(s.label);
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
  private async configuredBoard(effort: string): Promise<EffortHome | undefined> {
    let live = this.find(effort);
    while (live) {
      if (!live.page) await live.running;
      const current = this.find(effort);
      if (current === live) {
        if (!live.page) throw new Error(effort + ": no board yet");
        return live.page as EffortHome;
      }
      live = current;
    }
    const closed = this.offline.find((cfg) => [cfg.name, cfg.session].includes(effort));
    if (closed) return this.publishBoard(closedHome(closed) as EffortHome);
  }
  private plainBoard(cfg: Bag): Promise<EffortHome> {
    const existing = this.readingPlainBoards.get(cfg.name);
    if (existing) return existing;
    // Plain sessions have no Live to serialize captures. Two clients can share one observation and its revision.
    const read = (async () => {
      const { sid } = await this.link.request("snap", { args: { name: cfg.session } });
      if (!sid) throw Error("no Rex session named " + cfg.session);
      const raw = await this.link.request("snap", { args: { sid } });
      const snapshot = await home(cfg, await collect(cfg, { sid, blocks: projectBlocks(raw, cfg) }));
      // Configured ownership may have changed while the asynchronous plain observation was in flight.
      return (await this.configuredBoard(cfg.name)) ?? this.publishBoard(snapshot as EffortHome);
    })().finally(() => this.readingPlainBoards.delete(cfg.name));
    this.readingPlainBoards.set(cfg.name, read);
    return read;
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
          protocol: engineCapabilities,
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
      case "portfolio":
      case "board": {
        const deadline = Date.now() + 15000;
        while (!this.ready && !this.closed && Date.now() < deadline) await delay(30);
        if (!this.ready) throw new Error("Rex sessions unavailable");
        if (q.op === "board") return (await this.configuredBoard(q.effort)) ?? this.plainBoard(loadConfig(q.effort));
        const out: [string, Bag][] = [];
        for (const lv of this.lives.values()) {
          if (!lv.info) await lv.running;
          out.push([lv.cfg._path, lv.info || (await summary(lv.cfg, true))]);
        }
        return withProjectResolution(() => {
          const labels = this.labels();
          for (const cfg of this.offline)
            out.push([cfg._path, summary(cfg, false, undefined, doctor(cfg, labels, [], false))]);
          return [
            ...out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, s]) => s),
            ...this.plain.map((label) => summary(loadConfig(label), true)),
          ];
        });
      }
      case "handoff": {
        const cfg = loadConfig(q.effort),
          lv = this.find(cfg.session);
        if (!this.link.up || this.offline.some((c) => c.session === cfg.session)) return handoff(cfg, false);
        if (lv?.d) return handoff(cfg, true, lv.d);
        const { sid } = await this.link.request("snap", { args: { name: cfg.session } });
        if (!sid) return handoff(cfg, false);
        const raw = await this.link.request("snap", { args: { sid } });
        const data = await collect(cfg, { sid, blocks: projectBlocks(raw, cfg) });
        return handoff(cfg, true, data);
      }
      case "archived": {
        const cfg = loadConfig(q.effort),
          live = this.find(cfg.session);
        if (live?.d) return archived(cfg, new Set<string>(live.d.blocks.map((b: Bag) => b.id)));
        if (!this.link.up) return archived(cfg);
        const { sid } = await this.link.request("snap", { args: { name: cfg.session } });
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
const executable = () => join(root, "bin", "rex-effort");

async function connect(): Promise<Socket | null> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: serveSocketPath, allowHalfOpen: true });
    const fail = (e: NodeJS.ErrnoException) => {
      socket.destroy();
      if (e.code === "ECONNREFUSED" || e.code === "ENOENT") resolve(null);
      else reject(e);
    };
    socket.once("error", fail);
    socket.once("connect", () => {
      socket.removeListener("error", fail);
      resolve(socket);
    });
  });
}

// The Mac app requires a TypeScript owner. Ping also identifies older listeners
// that wait until Rex connects before announcing link state.
const foreign = (message: string) => Object.assign(new Error(message), { exitCode: 78 });
async function identify(socket: Socket) {
  const id = "rex-effort-runtime-" + process.pid;
  const answer = await new Promise<{ runtime?: string; buffered: string }>((resolve, reject) => {
    let buffered = "",
      carry = "";
    const timer = setTimeout(
      () => finish(foreign("The running rex-effort service did not identify itself. Restart it and reconnect.")),
      7000,
    );
    const cleanup = () => {
      clearTimeout(timer);
      socket.pause();
      socket.off("data", read);
      socket.off("error", finish);
      socket.off("end", end);
    };
    function finish(e: Error) {
      cleanup();
      reject(e);
    }
    function end() {
      finish(foreign("The running rex-effort service closed during startup."));
    }
    function read(chunk: string) {
      carry += chunk;
      for (let ix = carry.indexOf("\n"); ix >= 0; ix = carry.indexOf("\n")) {
        const line = carry.slice(0, ix + 1);
        carry = carry.slice(ix + 1);
        let msg: Bag;
        try {
          msg = JSON.parse(line);
        } catch {
          finish(foreign("The rex-effort service returned invalid JSON"));
          return;
        }
        if (msg.id === id) {
          cleanup();
          resolve({ runtime: msg.result?.runtime, buffered: buffered + carry });
          return;
        }
        buffered += line;
      }
    }
    socket.setEncoding("utf8");
    socket.on("data", read);
    socket.once("error", finish);
    socket.once("end", end);
    socket.write(JSON.stringify({ id, op: "ping" }) + "\n");
  });
  if (answer.runtime !== "typescript")
    throw foreign(
      "A legacy rex-effort service owns the socket. Restart that service with the TypeScript CLI and reconnect.",
    );
  return answer.buffered;
}

async function relay(socket: Socket) {
  try {
    const buffered = await identify(socket);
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

async function connectDaemon() {
  let socket = await connect();
  if (socket) return relay(socket);
  const release = await acquireLock(join(stateDir, "serve.start.lock"));
  try {
    socket = await connect();
    if (!socket) {
      const probe = await acquireLock(serveLockPath, true);
      if (probe) {
        probe();
        const fd = openSync(join(stateDir, "serve.log"), "a", 0o600);
        try {
          const child = spawn(process.execPath, [executable(), "serve", "--daemon"], {
            detached: true,
            stdio: ["ignore", fd, fd],
            env: { ...process.env, REX_EFFORT_CONNECT_DAEMON: "1" },
          });
          await new Promise<void>((resolve, reject) => {
            child.once("spawn", resolve);
            child.once("error", reject);
          });
          child.unref();
        } finally {
          closeSync(fd);
        }
      }
      const until = Date.now() + 10000;
      while (!socket && Date.now() < until) {
        await delay(75);
        socket = await connect();
      }
    }
  } finally {
    release?.();
  }
  if (!socket) throw new Error("The rex-effort service did not open its socket. See " + join(stateDir, "serve.log"));
  return relay(socket);
}

const launchLabel = "com.rex-effort.serve";
const bridgeLabel = "com.rex-effort.bridge"; // serve --http: the bridge for browsers and other hosts
export function plist(argv: string[], pathEnv: string, workdir: string, logPath: string, electron = false, label = launchLabel) {
  const element = (s: string) =>
    "<string>" + s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</string>";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    "<key>Label</key>" + element(label),
    "<key>ProgramArguments</key><array>" + argv.map(element).join("") + "</array>",
    "<key>RunAtLoad</key><true/>",
    "<key>KeepAlive</key><true/>",
    "<key>EnvironmentVariables</key><dict><key>PATH</key>" +
      element(pathEnv) +
      (electron ? "<key>ELECTRON_RUN_AS_NODE</key><string>1</string>" : "") +
      "</dict>",
    "<key>StandardErrorPath</key>" + element(logPath),
    "<key>StandardOutPath</key>" + element(logPath),
    "<key>WorkingDirectory</key>" + element(workdir),
    "</dict></plist>",
    "",
  ].join("\n");
}

function install(remove: boolean, http: boolean, entry = executable()) {
  if (process.platform !== "darwin") throw new Error("launchd requires macOS");
  const label = http ? bridgeLabel : launchLabel,
    mode = http ? "--http" : "--daemon",
    log = join(stateDir, http ? "bridge.log" : "serve.log");
  const file = join(homedir(), "Library", "LaunchAgents", label + ".plist"),
    domain = "gui/" + process.getuid!();
  spawnSync("launchctl", ["bootout", domain + "/" + label], { stdio: "ignore" });
  if (remove) {
    rmSync(file, { force: true });
    console.log("removed " + file);
    return;
  }
  const args = [process.execPath, entry, "serve", mode];
  if (existsSync(join(effortHome, ".env.onepass"))) args.unshift(run("/usr/bin/which", "dev-env").trim(), "--");
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(effortHome, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(file, plist(args, process.env.PATH || "", effortHome, log, !!process.versions.electron, label), {
    mode: 0o600,
  });
  run("launchctl", "bootstrap", domain, file);
  console.log(file + ": rex-effort serve " + mode + " runs now and at every login");
}

export type ServeBridge = { entry: string; http: () => Promise<void>; password: (action?: string) => unknown };

export async function serveCommand(args: string[], bridge?: ServeBridge) {
  if (args.includes("--password")) {
    if (!bridge) throw Error("The bridge password command requires an Effort client");
    return bridge.password(args[args.indexOf("--password") + 1]);
  }
  if (args.includes("--install") || args.includes("--uninstall")) {
    if (args.includes("--http") && !bridge) throw Error("The HTTP bridge requires an Effort client");
    return install(args.includes("--uninstall"), args.includes("--http"), bridge?.entry);
  }
  mkdirSync(stateDir, { recursive: true });
  delete process.env.REX_BLOCK;
  delete process.env.REX_SESSION;
  if (args.includes("--http")) {
    if (!bridge) throw Error("The HTTP bridge requires an Effort client");
    return bridge.http();
  }
  if (args.includes("--connect")) return connectDaemon();
  const daemon = args.includes("--daemon");
  let lease: (() => void) | null = null;
  while (!lease) {
    if (!daemon) {
      const socket = await connect();
      if (socket) return relay(socket);
    }
    lease = await acquireLock(serveLockPath, true);
    if (!lease) {
      if (daemon && process.env.REX_EFFORT_CONNECT_DAEMON === "1") return;
      await delay(100);
    }
  }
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
        const result = await traceOperation("host", request.op, (): Promise<unknown> => {
          switch (request.op) {
            case "burst.check": return checkBurstInWorker(request.params, undefined, captureBurstSession);
            case "burst.create": return bursts.create(request.params);
            case "terminal.history": return history.query(request.params);
            case "terminal.capture":

            case "terminal.key":
            case "terminal.answer":
            case "terminal.approve":
            case "terminal.place":
            case "terminal.detach":
            case "terminal.reopen":
            case "port.lease":
            case "service.start":
              return runWorkflowInWorker(new URL("./terminalOperations.ts", import.meta.url), request.op, request.params, {
                timeoutMs: request.op === "terminal.reopen" ? 120_000 : 30_000,
              });
            case "operation.lookup": return lookupOperation(request.params.effort, request.params.requestId);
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
            case "proof.post":
            case "recorder.request":
            case "recorder.answer":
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
        }, request.traceparent);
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
      socket?.end();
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
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGINT", stop);
    const workersStopped = Promise.all([bursts.stop(), stopWorkflowWorkers(), delivery.stop(), history.close().then(() => true)]);
    for (const socket of sockets) socket.destroy();
    if (bound) await new Promise<void>((resolve) => srv.close(() => resolve()));
    const [, , drained] = await Promise.all([model.close(), link.close(), workersStopped]);
    if (drained.every(Boolean)) lease();
    if (!daemon) process.stdin.pause();
  }
}
