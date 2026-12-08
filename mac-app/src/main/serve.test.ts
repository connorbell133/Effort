import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { type RexEvent, serveLink } from "./serve.ts";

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
  assert.equal(link.up(), false, "a Python serve greeting cannot satisfy a parity read");
  peer.say({ link: "up", engine: "typescript-read" });
  const waiting = link.request("screen", { block: "block:1" });
  peer.say({ link: "down", engine: "typescript-read" });
  await assert.rejects(waiting, /Rex link down/);
  assert.equal(link.up(), false);
  link.stop();
});
