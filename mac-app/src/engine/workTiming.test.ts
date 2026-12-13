import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { durationStats, readWorkTiming, WORK_TIMING_MAX_BYTES, WorkTimingRecorder } from "./workTiming.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "effort-timing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = { state: join(dir, "state.json"), interval: 1 };
  const file = cfg.state + ".work-timing.json";
  const base = Date.now() - 80_000;
  const at = (seconds: number) => base + seconds * 1000;
  const date = (seconds: number) => new Date(at(seconds)).toISOString();
  return { cfg, file, at, date };
}

test("time is counted once across a harness switch, with independent agents and unknown samples", t => {
  const { cfg, file, at, date } = fixture(t);
  const span = { from: at(0), to: at(6) };
  assert.equal(readWorkTiming(cfg, span).coverage.ratio, null);
  assert.equal(existsSync(file), false);
  const record = new WorkTimingRecorder(cfg);
  const st = { spawned: { "block:a": { at: date(0) }, "block:b": { at: date(0) } }, predecessors: {} };
  const a = (state: string) => ({
    id: "block:a", state, name: "private-agent-name", screen: "private terminal content", cwd: "/private/project",
    status: { records: [{ state: "working" }, { state: "working" }] },
  });
  const next = (state: string) => ({ id: "block:next", state });
  const b = (state: string) => ({ id: "block:b", state });
  record.snapshot([a("working"), b("idle")], st, at(0), true);
  record.snapshot([a("working"), b("working")], st, at(1), true);
  st.predecessors = { "block:next": "block:a" };
  record.snapshot([a("working"), next("idle"), b("working")], st, at(2), true);
  // A delayed block-only event about the old harness does not overwrite its successor's observation.
  record.snapshot([a("working")], st, at(2.5), false);
  record.snapshot([next("idle"), b("")], st, at(3), true);
  record.snapshot([next("working"), b("working")], st, at(4), true);
  record.snapshot([next("working")], st, at(5), true);
  record.flush();

  const report = readWorkTiming(cfg, span);
  assert.deepEqual(report.coverage, { observedMs: 7000, totalMs: 11000, ratio: 7 / 11, bursts: 2, ongoing: 1 });
  assert.deepEqual(report.work.working, { n: 2, meanMs: 2000, medianMs: 2000, p90Ms: 3000 });
  assert.deepEqual(report.work.waiting, { n: 2, meanMs: 1500, medianMs: 1500, p90Ms: 2000 });
  assert.deepEqual(report.work.unknown, { n: 2, meanMs: 2000, medianMs: 2000, p90Ms: 3000 });
  assert.equal(report.work.observed.meanMs, 3500);
  const persisted = readFileSync(file, "utf8");
  for (const original of ["block:a", "block:b", "block:next", "private-agent-name", "terminal content", "/private/project"])
    assert.equal(persisted.includes(original), false);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("suspend, link loss and engine restart leave unknown gaps even across identical working states", t => {
  const { cfg, at, date } = fixture(t);
  const st = { spawned: { "block:a": { at: date(0) } } };
  const running = [{ id: "block:a", state: "working" }];
  let recorder = new WorkTimingRecorder(cfg);
  recorder.snapshot(running, st, at(0), true);
  recorder.snapshot(running, st, at(1), true);
  recorder.snapshot(running, st, at(18), true);
  recorder.gap(at(19));
  recorder.snapshot(running, st, at(20), true);
  recorder.flush();
  recorder = new WorkTimingRecorder(cfg);
  recorder.snapshot(running, st, at(21), true);
  recorder.snapshot(running, st, at(22), true);
  recorder.flush();

  const report = readWorkTiming(cfg, { from: at(0), to: at(23) });
  assert.deepEqual(report.coverage, { observedMs: 2000, totalMs: 23000, ratio: 2 / 23, bursts: 1, ongoing: 1 });
  assert.equal(report.work.working.meanMs, 2000);
  assert.equal(report.work.unknown.meanMs, 21000);
  const duringSleep = readWorkTiming(cfg, { from: at(3), to: at(10) });
  assert.equal(duringSleep.work.working.n, 0, "missing evidence is excluded from working distributions");
  assert.equal(duringSleep.coverage.ratio, 0);
});

test("ask exposure needs fresh observations to attribute a resume; separate queue cohorts use durable event times", t => {
  const { cfg, at, date } = fixture(t);
  const st = { spawned: { "block:a": { at: date(0) } } };
  const b = (state: string, ask?: number, via?: string) => [{
    id: "block:a", state, ...(ask === undefined ? {} : { signal: { action: "ask", at: date(ask), text: "private question", via } }),
  }];
  const recorder = new WorkTimingRecorder(cfg);
  recorder.snapshot(b("idle", 0), st, at(1), true);
  recorder.snapshot(b("idle"), st, at(2), true); // a reply does not prove resumed work
  recorder.snapshot(b("working"), st, at(3), true);
  recorder.snapshot(b("blocked", 4), st, at(4), true);
  recorder.gap(at(4.5));
  recorder.snapshot(b("blocked", 4), st, at(5), true);
  recorder.snapshot(b("working"), st, at(6), true);
  recorder.snapshot(b("blocked", 7, "screen"), st, at(7), true);
  recorder.snapshot(b("blocked", 8), st, at(8), true);
  recorder.queue({ queue: [{ request_id: "private-vanished", at: date(1) }] }, [], at(8));
  recorder.queue({ queue: [{ request_id: "private-pending", at: date(4) }] }, [
    { action: "queue_start", request_id: "private-completed", queued_at: date(1), started_at: date(5) },
    { action: "queue_cancel", request_id: "private-canceled", queued_at: date(2), at: date(6) },
    { action: "queue_start", request_id: "legacy-without-queue-time", at: date(6) },
  ], at(9));
  recorder.flush();
  const report = readWorkTiming(cfg, { from: at(0), to: at(10) });
  assert.deepEqual(report.asks.rows.map(row => [row.outcome, row.durationMs]), [
    ["observed", 2000], ["unknown", null], ["pending", null],
  ]);
  assert.deepEqual(report.queue.rows.map(row => [row.outcome, row.durationMs]), [
    ["unknown", null], ["pending", null], ["observed", 4000], ["excluded", null],
  ]);
  assert.deepEqual(report.queue.duration, { n: 1, meanMs: 4000, medianMs: 4000, p90Ms: 4000 });
  assert.deepEqual(report.asks.duration, { n: 1, meanMs: 2000, medianMs: 2000, p90Ms: 2000 });
  const cutOff = readWorkTiming(cfg, { from: at(0), to: at(4) });
  assert.equal(cutOff.queue.duration.n, 0, "a start outside the report window must not be counted as finished");
  assert.equal(cutOff.queue.rows.find(row => row.startedAt === at(1) && row.observedAt === at(4))?.outcome, "pending");
  assert.ok([...report.asks.rows, ...report.queue.rows].every(row => /^[a-f\d]{64}$/.test(row.id)));
});

test("percentiles use the nearest observed p90 and the middle pair for an even cohort", () => {
  assert.deepEqual(durationStats([]), { n: 0, meanMs: null, medianMs: null, p90Ms: null });
  assert.deepEqual(durationStats([100, 7, 3, 4, 1, 5, 2, 6, 8, 9]), { n: 10, meanMs: 14.5, medianMs: 5.5, p90Ms: 9 });
});

test("a damaged local timing file yields missing coverage and can be rebuilt from observations", t => {
  const { cfg, file, at, date } = fixture(t);
  const query = { from: at(0), to: at(2) };
  const invalid = JSON.stringify({ version: 1, key: "a".repeat(64), since: at(0), tracks: { ["a".repeat(64)]: null }, asks: {}, queue: {} });
  writeFileSync(file, invalid, { mode: 0o600 });
  assert.equal(readWorkTiming(cfg, query).coverage.ratio, null);
  assert.equal(readFileSync(file, "utf8"), invalid, "the report did not rewrite existing data");
  const recorder = new WorkTimingRecorder(cfg);
  const st = { spawned: { "block:a": { at: date(0) } } };
  const snapshot = [{ id: "block:a", state: "idle" }];
  recorder.snapshot(snapshot, st, at(0), true);
  recorder.snapshot(snapshot, st, at(1), true);
  recorder.flush();
  assert.equal(readWorkTiming(cfg, query).work.waiting.meanMs, 1000);
});

test("the optional timing reader rejects unsafe paths, modes and oversized files without blocking", t => {
  const { cfg, file, at } = fixture(t);
  const query = { from: at(0), to: at(2) };
  execFileSync("mkfifo", [file]);
  const source = `
    import { readWorkTiming } from ${JSON.stringify(new URL("./workTiming.ts", import.meta.url).href)};
    console.log(readWorkTiming(${JSON.stringify(cfg)}, ${JSON.stringify(query)}).coverage.ratio);
  `;
  const fifo = spawnSync(process.execPath, ["--input-type=module", "-e", source], { encoding: "utf8", timeout: 3000 });
  assert.ifError(fifo.error);
  assert.equal(fifo.status, 0, fifo.stderr);
  assert.equal(fifo.stdout.trim(), "null");
  rmSync(file);
  const target = file + ".external";
  const valid = JSON.stringify({
    version: 1, key: "a".repeat(64), since: at(0), asks: {}, queue: {},
    tracks: { ["b".repeat(64)]: { at: at(1), state: "working", epoch: "fixture", active: false,
      spans: [{ from: at(0), to: at(1), state: "working" }] } },
  });
  writeFileSync(target, valid, { mode: 0o600 });
  symlinkSync(target, file);
  assert.equal(readWorkTiming(cfg, query).coverage.ratio, null);
  rmSync(file);
  writeFileSync(file, valid.padEnd(WORK_TIMING_MAX_BYTES + 1), { mode: 0o600 });
  assert.equal(readWorkTiming(cfg, query).coverage.ratio, null);
  rmSync(file);
  writeFileSync(file, valid, { mode: 0o600 });
  chmodSync(file, 0o644);
  assert.equal(readWorkTiming(cfg, query).coverage.ratio, null);
  const record = new WorkTimingRecorder(cfg);
  record.snapshot([{ id: "block:a", state: "working" }], { spawned: { "block:a": {} } }, at(0), true);
  record.flush();
  assert.equal(readFileSync(file, "utf8"), valid, "a file with unsafe permissions is not overwritten");
});

test("the byte ceiling coalesces the oldest observations into unknown coverage", t => {
  const { cfg, file, at } = fixture(t);
  const makeSpan = (i: number) => ({
    from: at(0) + i, to: at(0) + i + 1, state: i % 2 ? "waiting" : "working",
  });
  const track = { at: at(25), state: "unknown", epoch: "fixture", active: false, spans: [makeSpan(0)] };
  const store = { version: 1, key: "a".repeat(64), since: at(0), tracks: { ["b".repeat(64)]: track }, asks: {}, queue: {} };
  const encode = () => JSON.stringify(store, null, 2) + "\n";
  const one = Buffer.byteLength(encode());
  track.spans.push(makeSpan(1));
  const sizePerSpan = Buffer.byteLength(encode()) - one;
  const count = 1 + Math.floor((WORK_TIMING_MAX_BYTES - one) / sizePerSpan);
  track.spans = Array.from({ length: count }, (_, i) => makeSpan(i));
  writeFileSync(file, encode(), { mode: 0o600 });
  const range = { from: at(0), to: at(26) };
  assert.equal(readWorkTiming(cfg, range).coverage.observedMs, count);
  const recorder = new WorkTimingRecorder(cfg);
  recorder.snapshot([{ id: "block:new", state: "idle" }], { spawned: { "block:new": {} } }, at(25), true);
  recorder.flush();
  assert.ok(statSync(file).size <= WORK_TIMING_MAX_BYTES);
  const report = readWorkTiming(cfg, range);
  assert.equal(report.coverage.totalMs, count + 1000);
  assert.ok(report.coverage.observedMs < count);
  assert.ok(report.coverage.observedMs > 0);
  assert.ok((report.work.unknown.meanMs ?? 0) > 500);
});
