import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type Stats } from "node:fs";
import { blockChain } from "../shared/blockChain.ts";
import { writeJson, type Bag } from "./core.ts";

type State = "working" | "waiting" | "unknown";
type Span = { from: number; to: number; state: State };
type Activity = { state: State; startedAt: number | null; ended: boolean; askAt: number | null };
type Track = { at: number; state: State; epoch: string; active: boolean; spans: Span[]; ask?: string };
type Tracks = Record<string, Track>;
type Cohorts = Record<string, TimingCohortRow>;
type Stored = { version: 1; key: string; since: number; tracks: Tracks; asks: Cohorts; queue: Cohorts };
type Window = { from: number; to: number };
export type TimingCohortRow = {
  id: string; startedAt: number; observedAt: number; durationMs: number | null;
  outcome: "observed" | "pending" | "unknown" | "excluded";
};
export type DurationStats = { n: number; meanMs: number | null; medianMs: number | null; p90Ms: number | null };
export type WorkTimingSample = { workingMs: number; waitingMs: number; unknownMs: number; ongoing: boolean };
export type WorkTimingReport = Window & {
  work: Record<State | "observed", DurationStats>;
  samples: WorkTimingSample[];
  coverage: { observedMs: number; totalMs: number; ratio: number | null; bursts: number; ongoing: number };
  asks: { rows: TimingCohortRow[]; duration: DurationStats };
  queue: { rows: TimingCohortRow[]; duration: DurationStats };
};

const flushMs = 15_000;
const retentionMs = 90 * 86400_000;
export const WORK_TIMING_MAX_BYTES = 2 * 1024 * 1024;
const storePath = (cfg: Bag) => cfg.state + ".work-timing.json";
const opaque = (value: unknown) => typeof value === "string" && /^[a-f\d]{64}$/.test(value);
const knownState = (value: unknown) => value === "working" || value === "waiting" || value === "unknown";
const timeValue = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const table = (value: unknown) => !!value && typeof value === "object" && !Array.isArray(value);

function timestamp(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function ownerFile(stat: Stats): boolean {
  const uid = process.getuid?.();
  return stat.isFile() && (stat.mode & 0o077) === 0 && (uid === undefined || stat.uid === uid);
}

function readBounded(cfg: Bag): Bag | null {
  const fd = openSync(storePath(cfg), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!ownerFile(stat) || stat.size === 0 || stat.size > WORK_TIMING_MAX_BYTES) return null;
    const data = Buffer.allocUnsafe(stat.size + 1);
    let size = 0;
    while (size < data.length) {
      const bytes = readSync(fd, data, size, data.length - size, null);
      if (!bytes) break;
      size += bytes;
    }
    return size === stat.size ? JSON.parse(data.toString("utf8", 0, size)) : null;
  } finally { closeSync(fd); }
}

function readStore(cfg: Bag): Stored | null {
  try {
    const raw = readBounded(cfg);
    if (!raw || raw.version !== 1 || !opaque(raw.key) || !timeValue(raw.since)
      || !table(raw.tracks) || !table(raw.asks) || !table(raw.queue)) return null;
    for (const [id, track] of Object.entries<Track>(raw.tracks))
      if (!opaque(id) || !track || !timeValue(track.at) || !knownState(track.state) || typeof track.active !== "boolean"
        || typeof track.epoch !== "string" || (track.ask !== undefined && !opaque(track.ask))
        || !Array.isArray(track.spans) || !track.spans.every(span =>
          span && timeValue(span.from) && timeValue(span.to) && span.from < span.to && knownState(span.state))) return null;
    for (const cohort of [raw.asks, raw.queue])
      for (const [id, row] of Object.entries<TimingCohortRow>(cohort))
        if (!opaque(id) || !row || row.id !== id || !timeValue(row.startedAt) || !timeValue(row.observedAt)
          || (row.durationMs !== null && !timeValue(row.durationMs))
          || !["observed", "pending", "unknown", "excluded"].includes(row.outcome)) return null;
    return raw as Stored;
  } catch {
    return null;
  }
}

function newStore(at: number): Stored {
  return { version: 1, key: randomBytes(32).toString("hex"), since: at, tracks: {}, asks: {}, queue: {} };
}

function handle(store: Stored, kind: string, ...parts: unknown[]): string {
  return createHmac("sha256", store.key).update(JSON.stringify([kind, ...parts])).digest("hex");
}

function addSpan(spans: Span[], from: number, to: number, state: State) {
  if (to <= from) return;
  const last = spans.at(-1);
  if (last?.to === from && last.state === state) last.to = to;
  else spans.push({ from, to, state });
}

/** One normalized status per spawned burst. Parallel Rex records for an agent never become extra activity. */
function activities(blocks: Bag[], st: Bag, at: number): Map<string, Activity> {
  const subjects = new Map<string, Activity>();
  for (const block of blocks) {
    if (typeof block.id !== "string") continue;
    const chain = blockChain(st, block.id);
    const id = chain[0] ?? block.id;
    const record = st.spawned?.[id] ?? st.spawned?.[block.id];
    if (!record) continue;
    if (chain.at(-1) !== block.id) continue;
    const state = block.state === "working" ? "working"
      : ["idle", "blocked", "done"].includes(block.state) ? "waiting" : "unknown";
    const ask = block.signal?.action === "ask" && !block.signal.via ? timestamp(block.signal.at) : null;
    subjects.set(id, {
      state, startedAt: timestamp(record.at), ended: block.state === "exited",
      askAt: ask !== null && ask <= at ? ask : null,
    });
  }
  return subjects;
}

function updateAsk(store: Stored, id: string, track: Track, activity: Activity, at: number, continuous: boolean) {
  const active = track.ask ? store.asks[track.ask] : undefined;
  const ask = activity.askAt === null ? null : handle(store, "ask", id, activity.askAt);
  if (active?.outcome === "pending") {
    const resumed = continuous && activity.state === "working";
    if (resumed || !continuous || (ask && ask !== active.id) || activity.ended) {
      active.observedAt = at;
      active.outcome = resumed ? "observed" : "unknown";
      active.durationMs = resumed ? at - active.startedAt : null;
      delete track.ask;
    } else active.observedAt = at;
  }
  if (!ask || activity.ended || activity.state !== "waiting" || store.asks[ask]) return;
  // The signal timestamp identifies this ask. Exposure starts when it first appeared in a fresh snapshot.
  store.asks[ask] = { id: ask, startedAt: at, observedAt: at, durationMs: null, outcome: "pending" };
  track.ask = ask;
}

function advance(store: Stored, id: string, activity: Activity, at: number, epoch: string, maxGap: number) {
  const track = store.tracks[id];
  if (track && at < track.at) return;
  if (!track) {
    if (activity.ended) return;
    const spans: Span[] = [];
    addSpan(spans, Math.max(store.since, activity.startedAt ?? at), at, "unknown");
    const current = { at, state: activity.state, epoch, active: true, spans };
    store.tracks[id] = current;
    updateAsk(store, id, current, activity, at, false);
    return;
  }
  const continuous = track.active && epoch === track.epoch && at - track.at <= maxGap
    && track.state !== "unknown" && activity.state !== "unknown" && !activity.ended;
  if (track.active) addSpan(track.spans, track.at, at, continuous ? track.state : "unknown");
  updateAsk(store, id, track, activity, at, continuous);
  track.at = at;
  track.epoch = epoch;
  track.state = activity.state;
  track.active = !activity.ended;
}

function queueRows(store: Stored, st: Bag, actions: Bag[], at: number) {
  const current = new Set<string>();
  let changed = false;
  const save = (row: TimingCohortRow) => {
    const previous = store.queue[row.id];
    if (previous?.outcome === row.outcome && previous.durationMs === row.durationMs
      && previous.startedAt === row.startedAt && previous.observedAt === row.observedAt) return;
    store.queue[row.id] = row;
    changed = true;
  };
  for (const entry of st.queue ?? []) {
    const startedAt = timestamp(entry.at);
    if (startedAt === null || startedAt > at) continue;
    const id = handle(store, "queue", entry.request_id ?? [entry.name, entry.at]);
    current.add(id);
    const previous = store.queue[id];
    if (!previous || previous.outcome === "pending" || previous.outcome === "unknown")
      save({ id, startedAt, observedAt: at, durationMs: null, outcome: "pending" });
  }
  for (const action of actions) {
    const queued = action.action === "queue" || action.action === "defer";
    const started = action.action === "queue_start";
    const cancelled = action.action === "queue_cancel";
    if (!queued && !started && !cancelled) continue;
    const startedAt = timestamp(action.queued_at);
    const observedAt = timestamp(started ? action.started_at : action.at);
    if (startedAt === null || observedAt === null || observedAt < startedAt || observedAt > at) continue;
    const id = handle(store, "queue", action.request_id ?? [action.name, action.queued_at]);
    const previous = store.queue[id];
    if (queued && previous) continue;
    save({
      id, startedAt, observedAt, durationMs: started ? observedAt - startedAt : null,
      outcome: started ? "observed" : cancelled ? "excluded" : current.has(id) ? "pending" : "unknown",
    });
  }
  for (const row of Object.values(store.queue)) {
    if (row.outcome === "pending" && !current.has(row.id)) {
      row.outcome = "unknown";
      row.observedAt = at;
      changed = true;
    }
  }
  return changed;
}

function prune(store: Stored, at: number) {
  const cutoff = at - retentionMs;
  for (const [id, track] of Object.entries(store.tracks)) {
    if (!track.active && track.at < cutoff) delete store.tracks[id];
    else {
      track.spans = track.spans.filter(span => span.to > cutoff);
      if (track.spans[0] && track.spans[0].from < cutoff) track.spans[0].from = cutoff;
    }
  }
  for (const table of [store.asks, store.queue])
    for (const [id, row] of Object.entries(table))
      if (row.outcome !== "pending" && row.observedAt < cutoff) delete table[id];
}

function fitBudget(store: Stored): boolean {
  const fits = () => Buffer.byteLength(JSON.stringify(store, null, 2)) + 1 <= WORK_TIMING_MAX_BYTES;
  if (fits()) return true;
  const tracks = Object.values(store.tracks);
  const cohorts = [store.asks, store.queue];
  const dates = new Set(tracks.flatMap(track => track.spans.map(span => span.to)));
  for (const cohort of cohorts)
    for (const row of Object.values(cohort))
      if (row.outcome !== "pending") dates.add(row.observedAt);
  const ordered = [...dates].sort((a, b) => a - b);
  const batch = Math.max(1, Math.ceil(ordered.length / 8));
  for (let start = 0; start < ordered.length; start += batch) {
    const cutoff = ordered[Math.min(start + batch, ordered.length) - 1]!;
    for (const cohort of cohorts)
      for (const [id, row] of Object.entries(cohort))
        if (row.outcome !== "pending" && row.observedAt <= cutoff) delete cohort[id];
    for (const track of tracks) {
      const compacted: Span[] = [];
      for (const span of track.spans)
        addSpan(compacted, span.from, span.to, span.to <= cutoff ? "unknown" : span.state);
      track.spans = compacted;
    }
    if (fits()) return true;
  }
  return false;
}

/** One recorder under the existing per-effort Board lease. Reads never initialize or update this store. */
export class WorkTimingRecorder {
  private readonly cfg: Bag;
  private store: Stored | null;
  private epoch = randomUUID();
  private timer?: NodeJS.Timeout;
  private dirty = false;
  private lastFlush = 0;

  constructor(cfg: Bag) {
    this.cfg = cfg;
    this.store = readStore(cfg);
  }

  active(): boolean {
    return Object.values(this.store?.tracks ?? {}).some(track => track.active);
  }

  snapshot(blocks: Bag[], st: Bag, at: number, full: boolean) {
    const subjects = activities(blocks, st, at);
    if (!subjects.size && (!full || !this.store)) return;
    this.store ??= newStore(at);
    const present = new Set<string>();
    const cadence = Number(this.cfg.interval) * 1000;
    const maxGap = Number.isFinite(cadence) ? Math.max(3000, Math.min(120_000, 2 * cadence)) : 90_000;
    let changed = subjects.size > 0;
    for (const [root, activity] of subjects) {
      const id = handle(this.store, "burst", root);
      present.add(id);
      advance(this.store, id, activity, at, this.epoch, maxGap);
    }
    if (full) for (const [id, track] of Object.entries(this.store.tracks)) {
      if (present.has(id) || !track.active) continue;
      advance(this.store, id, { state: "unknown", ended: true, askAt: null, startedAt: null }, at, this.epoch, maxGap);
      changed = true;
    }
    if (changed) this.schedule();
  }

  queue(st: Bag, actions: Bag[], at: number) {
    if (!this.store && !st.queue?.length && !actions.some(action => action.queued_at)) return;
    this.store ??= newStore(at);
    if (queueRows(this.store, st, actions, at)) this.schedule();
  }

  gap(at = Date.now()) {
    this.epoch = randomUUID();
    if (!this.store) return;
    let changed = false;
    for (const track of Object.values(this.store.tracks)) {
      const active = track.ask && this.store.asks[track.ask];
      if (!active || active.outcome !== "pending" || at < track.at) continue;
      active.outcome = "unknown";
      active.observedAt = at;
      delete track.ask;
      changed = true;
    }
    if (changed) this.schedule();
  }

  private schedule() {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), Math.max(0, flushMs - (Date.now() - this.lastFlush)));
    this.timer.unref();
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty || !this.store) return;
    this.lastFlush = Date.now();
    try {
      const existing = lstatSync(storePath(this.cfg), { throwIfNoEntry: false });
      if (existing && !ownerFile(existing)) return;
      prune(this.store, this.lastFlush);
      if (!fitBudget(this.store)) return;
      writeJson(storePath(this.cfg), this.store);
      this.dirty = false;
    } catch {
      // Timing is best effort. Board state and commands must survive an unavailable store.
    }
  }
}

export function durationStats(values: number[]): DurationStats {
  if (!values.length) return { n: 0, meanMs: null, medianMs: null, p90Ms: null };
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    n, meanMs: sorted.reduce((sum, value) => sum + value, 0) / n,
    medianMs: (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2,
    p90Ms: sorted[Math.ceil(n * 0.9) - 1]!,
  };
}

/** Interval samples can stop at the week boundary while queue and ask outcomes use a later evidence cutoff. */
export function readWorkTiming(cfg: Bag, { from, to }: Window, workThrough = to): WorkTimingReport {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw Error("Invalid work timing window");
  const store = readStore(cfg);
  const observedThrough = Math.min(to, workThrough, Date.now());
  const elapsed = (start: number, end: number) => Math.max(0, Math.min(observedThrough, end) - Math.max(from, start));
  const values = { working: [] as number[], waiting: [] as number[], observed: [] as number[], unknown: [] as number[] };
  const samples: WorkTimingSample[] = [];
  let observedMs = 0, totalMs = 0, ongoing = 0;
  for (const track of Object.values(store?.tracks ?? {})) {
    const totals = { working: 0, waiting: 0, unknown: 0 };
    let openAtCutoff = track.active && track.at <= observedThrough;
    for (const span of track.spans) {
      totals[span.state] += elapsed(span.from, span.to);
      openAtCutoff ||= span.from <= observedThrough && observedThrough < span.to;
    }
    if (track.active) totals.unknown += elapsed(track.at, to);
    const observed = totals.working + totals.waiting;
    const total = observed + totals.unknown;
    if (!total) continue;
    samples.push({ workingMs: totals.working, waitingMs: totals.waiting, unknownMs: totals.unknown, ongoing: openAtCutoff });
    if (openAtCutoff) ongoing++;
    if (observed) {
      values.working.push(totals.working);
      values.waiting.push(totals.waiting);
      values.observed.push(observed);
    }
    values.unknown.push(totals.unknown);
    observedMs += observed;
    totalMs += total;
  }
  const cohort = (source: Cohorts) => {
    const rows = Object.values(source).filter(row => row.startedAt >= from && row.startedAt < to)
      .map(row => row.observedAt <= to ? row : { ...row, observedAt: to, durationMs: null, outcome: "pending" as const });
    const duration = durationStats(rows.flatMap(row => row.outcome === "observed" && row.durationMs !== null ? [row.durationMs] : []));
    return { rows, duration };
  };
  return {
    from, to, samples,
    work: { working: durationStats(values.working), waiting: durationStats(values.waiting),
      observed: durationStats(values.observed), unknown: durationStats(values.unknown) },
    coverage: { observedMs, totalMs, ratio: totalMs ? observedMs / totalMs : null, bursts: values.unknown.length, ongoing },
    asks: cohort(store?.asks ?? {}), queue: cohort(store?.queue ?? {}),
  };
}
