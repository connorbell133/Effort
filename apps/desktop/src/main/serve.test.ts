import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { flushTelemetry, initializeTelemetry } from "../../../../engine/node/src/node/telemetry.ts";
import { applyBoardPatch, reconcileBoard, type BoardObservation } from "../../../../engine/node/src/shared/boardRevisions.ts";
import type { EffortHome, OperationReceipt } from "../../../../engine/node/src/shared/effort.ts";
import { board } from "../../../../engine/node/src/shared/fixtures.ts";
import { type RexEvent, serveLink } from "../../../../engine/node/src/node/engineClient.ts";

const exporter = new InMemorySpanExporter();
initializeTelemetry(exporter);

/** A stand-in `rex-effort serve`: what the client wrote, and a way to answer as serve would. */
function fakeServe() {
  const kids: { proc: ChildProcess; sent: any[]; say: (m: object) => void; exit: () => void }[] = [];
  const start = () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const proc = Object.assign(new EventEmitter(), { stdin, stdout, pid: 1000 + kids.length }) as unknown as ChildProcess;
    const sent: any[] = [];
    stdin.on("data", (b) => sent.push(...String(b).trim().split("\n").map((l) => JSON.parse(l))));
    kids.push({ proc, sent, say: (m) => stdout.write(`${JSON.stringify(m)}\n`), exit: () => proc.emit("close", 0) });
    return proc;
  };
  return { kids, start };
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test("requests go out as JSON lines with ids; answers and errors come back to the right caller", async () => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, onEvent: () => {}, onState: () => {} });
  link.start();
  f.kids[0]!.say({ link: "up" });
  await tick();
  const a = link.request<{ sessions: unknown[] }>("call", { method: "session.list" });
  const b = link.request("board", { effort: "Nope" });
  await tick();
  const [qa, qb] = f.kids[0]!.sent;
  assert.deepEqual(qa, { method: "session.list", id: 1, op: "call" });
  assert.deepEqual(qb, { effort: "Nope", id: 2, op: "board" });
  f.kids[0]!.say({ id: 2, error: "no effort Nope" });
  f.kids[0]!.say({ id: 1, result: { sessions: [] } });
  assert.deepEqual(await a, { sessions: [] });
  await assert.rejects(b, /no effort Nope/);
});

test("not up: a request rejects at once, so the caller takes the process path", async () => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, onEvent: () => {}, onState: () => {} });
  await assert.rejects(link.request("ping"), /not up/); // not started
  link.start();
  await assert.rejects(link.request("ping"), /not up/); // started, its Rex link not up yet
  f.kids[0]!.say({ link: "up" });
  f.kids[0]!.say({ link: "down" }); // serve restarts its link itself
  await tick();
  await assert.rejects(link.request("ping"), /not up/);
});

test("events and link state reach their callbacks; a dead serve fails what waits and starts again", async () => {
  const f = fakeServe();
  const events: RexEvent[] = [];
  const states: boolean[] = [];
  const link = serveLink({ start: f.start, onEvent: (e) => events.push(e), onState: (up) => states.push(up), retryMs: 10 });
  link.start();
  f.kids[0]!.say({ link: "up" });
  f.kids[0]!.say({ event: { event: "terminal.program_status_changed", session: "session:1", block: "block:2" } });
  f.kids[0]!.say({ event: { event: "block_closed", session: "session:1", block: "block:3" } });
  await tick();
  assert.deepEqual(events.map((e) => e.block), ["block:2", "block:3"]);
  const waiting = link.request("board", { effort: "E" });
  await tick();
  f.kids[0]!.exit();
  await assert.rejects(waiting, /exited/);
  assert.deepEqual(states, [true, false]);
  await tick(30);
  assert.equal(f.kids.length, 2, "started again");
  assert.equal(link.pid(), 1001);
  f.kids[1]!.say({ link: "up" });
  await tick();
  assert.equal(link.up(), true);
  link.stop();
  f.kids[1]!.exit();
  await tick(30);
  assert.equal(f.kids.length, 2, "stopped: not started again");
});

test("stop closes serve's stdin, which is how serve knows to exit with its link child", async () => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, onEvent: () => {}, onState: () => {} });
  link.start();
  let ended = false;
  f.kids[0]!.proc.stdin!.on("finish", () => (ended = true));
  link.stop();
  await tick();
  assert.ok(ended);
});

test("a patch line reaches onPatch, not a pending request", async () => {
  const f = fakeServe();
  const patches: unknown[] = [];
  const link = serveLink({ start: f.start, onEvent: () => {}, onState: () => {}, onPatch: (p) => patches.push(p) });
  link.start();
  f.kids[0]!.say({ link: "up" });
  f.kids[0]!.say({ patch: { effort: "e", prs: [] } });
  await tick();
  assert.deepEqual(patches, [{ effort: "e", prs: [] }]);
});

test("the desktop daemon link preserves revision evidence when a patch is dropped or replayed", async (t) => {
  const f = fakeServe();
  const snapshot = (sequence: number): EffortHome => {
    const home = board("Demo");
    return { ...home, session: `Board ${sequence}`, revision: { host: "local", epoch: "daemon", sequence, observedAt: home.at } };
  };
  let current: BoardObservation = { home: snapshot(1), retiredEpochs: [] };
  let repairs = 0;
  let repair: Promise<void> | undefined;
  const link = serveLink({ start: f.start, onEvent: () => {}, onState: () => {}, onPatch: (patch) => {
    const next = applyBoardPatch(current, patch);
    if (next) current = next;
    else {
      repairs++;
      repair = link.request<EffortHome>("board", { effort: "Demo" }).then((home) => {
        current = reconcileBoard(current, { home, retiredEpochs: [] })!;
      });
    }
  } });
  t.after(link.stop);
  link.start();
  const peer = f.kids[0]!;
  peer.say({ link: "up" });
  peer.say({ patch: { effort: "Demo", fields: { session: "Board 3" }, revision: snapshot(3).revision } });
  await tick();
  assert.equal(current.home.revision?.sequence, 1);
  const read = peer.sent.at(-1);
  assert.equal(read.op, "board");
  peer.say({ id: read.id, result: snapshot(3) });
  await repair;
  assert.deepEqual(current.home, snapshot(3));
  peer.say({ patch: { effort: "Demo", fields: { session: "late" }, revision: snapshot(2).revision } });
  peer.say({ patch: { effort: "Demo", fields: { session: "replayed" }, revision: snapshot(3).revision } });
  await tick();
  assert.deepEqual(current.home, snapshot(3));
  assert.equal(repairs, 1);
});

test("starting a live connection twice keeps the same requests and child", async () => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, onEvent: () => {}, onState: () => {} });
  link.start();
  f.kids[0]!.say({ link: "up" });
  link.start();
  assert.equal(f.kids.length, 1);
  const answer = link.request("ping");
  f.kids[0]!.say({ id: 1, result: "pong" });
  assert.equal(await answer, "pong");
  link.stop();
  assert.equal(link.up(), false);
});

test("a read socket requires its own engine and fails in-flight reads when Rex disconnects", async () => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, engine: "typescript-read", onEvent() {}, onState() {} });
  link.start();
  const peer = f.kids[0]!;
  peer.say({ link: "up" });
  assert.equal(link.up(), false, "a greeting without the engine cannot satisfy a read");
  peer.say({ link: "up", engine: "typescript-read" });
  const waiting = link.request("screen", { block: "block:1" });
  peer.say({ link: "down", engine: "typescript-read" });
  await assert.rejects(waiting, /Rex link down/);
  assert.equal(link.up(), false);
  link.stop();
});

const capabilities = (...operations: string[]) => ({ runtime: "typescript", protocol: { version: 1, operations } });

test("an identified TypeScript service can negotiate and answer a receipt lookup with Rex already down", async (t) => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, engine: "typescript", onEvent() {}, onState() {} });
  t.after(() => link.stop());
  link.start();
  const peer = f.kids[0]!;
  const params = { effort: "Demo", requestId: "launch-1" };
  peer.say({ link: "down", engine: "typescript" });
  assert.equal(link.up(), false);
  assert.equal(link.ready("operation.lookup"), true);
  await assert.rejects(link.requestEngine("board", { effort: "Demo" }), { code: "unavailable_before_dispatch" });
  await assert.rejects(link.request("operation.lookup", params), { code: "unavailable_before_dispatch" });
  const lookup = link.requestEngine("operation.lookup", params);
  assert.deepEqual(peer.sent, [{ id: 1, op: "ping" }]);
  peer.say({ id: 1, result: capabilities("operation.lookup", "board") });
  await tick();
  assert.deepEqual(peer.sent[1], { id: 2, version: 1, op: "operation.lookup", params });
  const receipt: OperationReceipt = {
    operation: "burst.create", host: "fixture-host", createdAt: "2026-12-13T00:00:00Z", updatedAt: "2026-12-13T00:00:00Z",
    result: { phase: "uncertain", ...params, message: "Launch confirmation was lost." }, evidence: { rexBlock: "unavailable" },
  };
  peer.say({ id: 2, version: 1, result: receipt });
  assert.deepEqual(await lookup, receipt);
});

test("a Rex disconnect preserves receipt lookups and fails Rex work during discovery and dispatch", async (t) => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, engine: "typescript", onEvent() {}, onState() {} });
  t.after(() => link.stop());
  link.start();
  const peer = f.kids[0]!;
  const params = { effort: "Demo", requestId: "launch-2" };
  peer.say({ link: "up", engine: "typescript" });
  const discovery = assert.rejects(link.requestEngine("poll", {}), { code: "unavailable_before_dispatch" });
  const lookup = link.requestEngine("operation.lookup", params);
  peer.say({ link: "down", engine: "typescript" });
  await discovery;
  peer.say({ id: 2, result: capabilities("operation.lookup", "poll") });
  await tick();
  peer.say({ link: "up", engine: "typescript" });
  const onWire = assert.rejects(link.requestEngine("poll", {}), { code: "disconnected_after_dispatch" });
  peer.say({ id: 4, result: capabilities("operation.lookup", "poll") });
  await tick();
  assert.deepEqual(peer.sent, [
    { id: 1, op: "ping" },
    { id: 2, op: "ping" },
    { id: 3, version: 1, op: "operation.lookup", params },
    { id: 4, op: "ping" },
    { id: 5, version: 1, op: "poll", params: {} },
  ]);
  peer.say({ link: "down", engine: "typescript" });
  await onWire;
  peer.say({ id: 3, version: 1, result: null });
  assert.equal(await lookup, null);

  const disconnected = assert.rejects(link.requestEngine("operation.lookup", params), { code: "disconnected_after_dispatch" });
  await tick();
  assert.deepEqual(peer.sent[5], { id: 6, version: 1, op: "operation.lookup", params });
  peer.exit();
  await disconnected;
  assert.equal(link.ready("operation.lookup"), false);
});

test("a down greeting without a TypeScript identity or typed capability cannot dispatch a receipt lookup", async (t) => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, engine: "typescript", onEvent() {}, onState() {} });
  t.after(() => link.stop());
  link.start();
  const peer = f.kids[0]!;
  const params = { effort: "Demo", requestId: "launch-3" };
  for (const engine of [undefined, "legacy", "typescript-read"]) {
    peer.say({ link: "down", engine });
    await assert.rejects(link.requestEngine("operation.lookup", params), { code: "unavailable_before_dispatch" });
  }
  assert.deepEqual(peer.sent, []);
  peer.say({ link: "down", engine: "typescript" });
  const absent = assert.rejects(link.requestEngine("operation.lookup", params), { code: "unsupported_operation", afterDispatch: false });
  peer.say({ id: 1, result: { runtime: "typescript", link: false } });
  await absent;
  assert.deepEqual(peer.sent, [{ id: 1, op: "ping" }]);
});

test("the typed client shares one ping and sends only advertised operations to a versioned peer", async (t) => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, onEvent() {}, onState() {} });
  t.after(() => link.stop());
  link.start();
  const peer = f.kids[0]!;
  peer.say({ link: "up", version: 1 });
  const board = link.requestEngine("board", { effort: "Demo" });
  const poll = link.requestEngine("poll", {});
  const unsupported = assert.rejects(link.requestEngine("handoff", { effort: "Demo" }), { code: "unsupported_operation" });
  assert.deepEqual(peer.sent, [{ id: 1, op: "ping" }]);
  peer.say({ id: 1, result: capabilities("board", "poll") });
  await unsupported;
  assert.deepEqual(peer.sent.slice(1), [
    { id: 2, op: "board", version: 1, params: { effort: "Demo" } },
    { id: 3, op: "poll", version: 1, params: {} },
  ]);
  peer.say({ id: 3, version: 1, result: { ok: true } });
  peer.say({ id: 2, version: 1, code: "invalid_request", error: "refused" });
  assert.deepEqual(await poll, { ok: true });
  await assert.rejects(board, { code: "invalid_request", message: "refused" });
  assert.equal(peer.sent.length, 3);
});

test("an older TypeScript engine gets the legacy message once after ping", async (t) => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, onEvent() {}, onState() {} });
  t.after(() => link.stop());
  link.start();
  const peer = f.kids[0]!;
  peer.say({ link: "up" });
  const params = { effort: "Demo" };
  const poll = link.requestEngine("poll", params);
  params.effort = "Changed after calling";
  peer.say({ id: 1, result: { runtime: "typescript", link: true } });
  await tick();
  assert.deepEqual(peer.sent, [{ id: 1, op: "ping" }, { id: 2, op: "poll", effort: "Demo" }]);
  peer.say({ id: 2, result: { ok: true } });
  assert.deepEqual(await poll, { ok: true });
});

test("an incompatible ping and cancellation during discovery leave the command off the wire", async (t) => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, onEvent() {}, onState() {} });
  t.after(() => link.stop());
  link.start();
  const peer = f.kids[0]!;
  peer.say({ link: "up" });
  const abort = new AbortController();
  const cancelled = assert.rejects(link.requestEngine("poll", {}, abort.signal), { code: "cancelled_before_dispatch" });
  const rejected = assert.rejects(link.requestEngine("poll", {}), { code: "unsupported_version" });
  abort.abort();
  await cancelled;
  peer.say({ id: 1, result: { runtime: "typescript", protocol: { version: 2, operations: ["poll"] } } });
  await rejected;
  assert.deepEqual(peer.sent, [{ id: 1, op: "ping" }]);
});

test("a dispatched command times out without legacy retry or replay on a new connection", async (t) => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, onEvent() {}, onState() {}, timeoutMs: 60, retryMs: 1 });
  t.after(() => link.stop());
  link.start();
  const first = f.kids[0]!;
  first.say({ link: "up" });
  const poll = link.requestEngine("poll", {});
  first.say({ id: 1, result: capabilities("poll") });
  await assert.rejects(poll, { code: "timeout_after_dispatch" });
  assert.deepEqual(first.sent, [{ id: 1, op: "ping" }, { id: 2, version: 1, op: "poll", params: {} }]);
  first.say({ id: 2, version: 1, result: { ok: true } });
  first.exit();
  await tick();
  const next = f.kids[1]!;
  next.say({ link: "up" });
  assert.deepEqual(next.sent, []);
  const nextPoll = link.requestEngine("poll", {});
  next.say({ id: 3, result: capabilities("poll") });
  await tick();
  const disconnected = assert.rejects(nextPoll, { code: "disconnected_after_dispatch" });
  next.say({ link: "down" });
  await disconnected;
  assert.deepEqual(next.sent, [{ id: 3, op: "ping" }, { id: 4, version: 1, op: "poll", params: {} }]);
});

test("an active tracer keeps the original wire format for earlier V1 and legacy peers", async (t) => {
  await flushTelemetry();
  exporter.reset();
  const peers = [capabilities("poll"), { runtime: "typescript" }];
  for (const [index, greeting] of peers.entries()) {
    const f = fakeServe();
    const link = serveLink({ start: f.start, onEvent() {}, onState() {} });
    t.after(() => link.stop());
    link.start();
    const peer = f.kids[0]!;
    peer.say({ link: "up" });
    const poll = link.requestEngine("poll", {});
    peer.say({ id: 1, result: greeting });
    await tick();
    const fields = index === 0 ? { version: 1, params: {} } : {};
    assert.deepEqual(peer.sent, [{ id: 1, op: "ping" }, { id: 2, op: "poll", ...fields }]);
    peer.say({ id: 2, result: { ok: true }, ...(index === 0 ? { version: 1 } : {}) });
    assert.deepEqual(await poll, { ok: true });
  }
  await flushTelemetry();
  assert.deepEqual(exporter.getFinishedSpans().map(span => span.name), ["effort.client.poll", "effort.client.poll"]);
});

test("preflight negotiates support before dispatch and snapshots skills", async (t) => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, onEvent() {}, onState() {} });
  t.after(() => link.stop());
  link.start();
  const peer = f.kids[0]!;
  peer.say({ link: "up" });
  const params = { effort: "Example", skills: ["original"] };
  const request = link.requestEngine("burst.check", params);
  const failed = assert.rejects(request, { code: "operation_failed", afterDispatch: true });
  params.skills[0] = "edited";
  peer.say({ id: 1, result: capabilities("burst.check") });
  await tick();
  assert.deepEqual(peer.sent[1], { id: 2, version: 1, op: "burst.check", params: { effort: "Example", skills: ["original"] } });
  peer.say({ id: 2, version: 1, code: "operation_failed", error: "missing skill" });
  await failed;
  assert.equal(peer.sent.length, 2);
});

test("preflight recognizes an older engine before writing the operation", async (t) => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, onEvent() {}, onState() {} });
  t.after(() => link.stop());
  link.start();
  const peer = f.kids[0]!;
  peer.say({ link: "up" });
  const absent = assert.rejects(link.requestEngine("burst.check", { effort: "Example" }),
    { code: "unsupported_operation", afterDispatch: false });
  peer.say({ id: 1, result: capabilities("board") });
  await absent;
  assert.deepEqual(peer.sent, [{ id: 1, op: "ping" }]);
});

test("a launch can outlive the default request timeout", async (t) => {
  const f = fakeServe();
  const link = serveLink({ start: f.start, onEvent() {}, onState() {} });
  t.after(() => link.stop());
  link.start();
  const peer = f.kids[0]!;
  peer.say({ link: "up" });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const receipt = link.requestEngine("burst.create", { effort: "Example", requestId: "slow-launch", task: "Work" });
  const query = assert.rejects(link.requestEngine("board", { effort: "Example" }), { code: "timeout_after_dispatch" });
  peer.say({ id: 1, result: capabilities("burst.create", "board") });
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(31_000);
  await query;
  const result = { phase: "started", effort: "Example", name: "Example", block: "block:example", requestId: "slow-launch" };
  peer.say({ id: 2, version: 1, result });
  assert.equal((await receipt).phase, "started");
});
