import assert from "node:assert/strict";
import { test } from "node:test";
import { applyBoardPatch, checkBoardWatermark, reconcileBoard, type BoardObservation } from "./boardRevisions.ts";
import type { BoardPatch, BoardRevision } from "./effort.ts";
import { board } from "./fixtures.ts";
import { keyedLoad } from "./sharedLoad.ts";

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
function snapshot(sequence: number, epoch = "first", host = "studio"): BoardObservation {
  const name = `Build@${host}`;
  const revision: BoardRevision = { host, epoch, sequence, observedAt: at(sequence) };
  return { home: { ...board(name), name, host, session: `Build ${sequence}`, at: revision.observedAt, revision }, retiredEpochs: [] };
}
function delta(sequence: number, epoch = "first", host = "studio"): BoardPatch {
  const { home } = snapshot(sequence, epoch, host);
  return { effort: home.name, fields: { session: home.session, at: home.at }, revision: home.revision };
}

test("Board snapshots and patches are ordered per host and epoch", () => {
  const second = snapshot(2);
  assert.strictEqual(reconcileBoard(second, snapshot(1)), second);
  assert.strictEqual(reconcileBoard(second, snapshot(5, "first", "laptop")), second);
  assert.strictEqual(applyBoardPatch(second, { ...delta(3, "first", "laptop"), effort: second.home.name }), second);
  assert.equal(applyBoardPatch(second, delta(4)), null);
  const third = applyBoardPatch(second, delta(3))!;
  assert.deepEqual(third.home, snapshot(3).home);
  assert.strictEqual(applyBoardPatch(third, delta(3)), third);
  assert.strictEqual(applyBoardPatch(third, delta(1)), third);

  assert.equal(applyBoardPatch(third, delta(1, "restart")), null);
  const restarted = reconcileBoard(third, snapshot(1, "restart"))!;
  assert.equal(restarted.home.revision?.epoch, "restart");
  assert.strictEqual(applyBoardPatch(restarted, delta(8)), restarted);
  assert.strictEqual(reconcileBoard(restarted, snapshot(8)), restarted);
});

test("compatibility snapshots keep the version floor until the host confirms a legacy reconnect", () => {
  const current = snapshot(2);
  const { revision: _revision, ...home } = snapshot(1).home;
  const legacy = { home, retiredEpochs: [] };
  assert.strictEqual(reconcileBoard(current, null), current);
  assert.strictEqual(reconcileBoard(current, legacy), current);
  assert.strictEqual(reconcileBoard(null, legacy), legacy);
  const rolledBack = reconcileBoard(current, { ...legacy, fromLegacyReconnect: true })!;
  assert.deepEqual(rolledBack.home, legacy.home);
  assert.strictEqual(reconcileBoard(rolledBack, snapshot(3)), rolledBack);
  assert.strictEqual(applyBoardPatch(rolledBack, delta(3)), rolledBack);
  const next = applyBoardPatch(rolledBack, { effort: home.name, fields: { session: "Legacy update" } });
  assert.equal(next?.home.session, "Legacy update");
  assert.deepEqual(reconcileBoard(next ?? null, snapshot(1, "upgrade"))?.home, snapshot(1, "upgrade").home);
});

test("keyed Board loading recovers a reordered gap and restart while another host stays intact", async (t) => {
  const loads = new Map<string, number>();
  let readStudio = async (): Promise<BoardObservation | null> => snapshot(1);
  const stores = keyedLoad<BoardObservation | null>(async (effort) => {
    loads.set(effort, (loads.get(effort) ?? 0) + 1);
    return effort.endsWith("@studio") ? readStudio() : snapshot(5, "unrelated", "laptop");
  }, () => () => {}, reconcileBoard);
  const studio = stores("Build@studio"), laptop = stores("Build@laptop");
  t.after(studio.subscribe(() => {}));
  t.after(laptop.subscribe(() => {}));
  // Let the initial subscription reads settle without issuing a second refresh.
  await new Promise<void>((resolve) => setImmediate(resolve));
  const healthy = laptop.get();
  const push = (p: BoardPatch) => stores.patch(p.effort, (h) => h && applyBoardPatch(h, p));

  let reply: (snapshot: BoardObservation | null) => void = () => {};
  readStudio = () => new Promise((resolve) => { reply = resolve; });
  push(delta(2));
  push(delta(4)); // revision 3 did not arrive; the last valid Board remains visible
  assert.deepEqual(studio.get().value?.home, snapshot(2).home);
  push(delta(3)); // arrives out of order, while the repair is in flight
  reply(snapshot(4));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(studio.get().value?.home, snapshot(4).home);
  const beforeReplay = studio.get();
  push(delta(2));
  push(delta(4));
  assert.strictEqual(studio.get(), beforeReplay);

  readStudio = async () => snapshot(1, "restart");
  push(delta(1, "restart"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(studio.get().value?.home, snapshot(1, "restart").home);
  readStudio = async () => { throw new Error("Studio unavailable"); };
  await studio.refresh();
  assert.equal(studio.get().error, "Studio unavailable");
  assert.deepEqual(studio.get().value?.home, snapshot(1, "restart").home);
  assert.strictEqual(laptop.get(), healthy);
  assert.equal(loads.get("Build@laptop"), 1);
});

test("pending snapshots keep newer observations and give an in-flight gap one repair without a read loop", async (t) => {
  let calls = 0;
  let read = async (): Promise<BoardObservation | null> => snapshot(2);
  const stores = keyedLoad<BoardObservation | null>(async () => { calls++; return read(); }, () => () => {}, reconcileBoard);
  const studio = stores("Build@studio");
  t.after(studio.subscribe(() => {}));
  await new Promise<void>((resolve) => setImmediate(resolve));
  const push = (p: BoardPatch) => studio.patch((h) => h && applyBoardPatch(h, p));

  push(delta(3));
  read = async () => snapshot(2);
  await studio.refresh();
  assert.deepEqual(studio.get().value?.home, snapshot(3).home);

  read = async () => {
    if (calls === 4) push(delta(8)); // continuing pushes during the one repair cannot start a loop
    return null;
  };
  const waiting = studio.refresh();
  push(delta(4));
  push(delta(7));
  await waiting;
  assert.equal(studio.get().loading, false);
  assert.deepEqual(studio.get().value?.home, snapshot(4).home);
  assert.equal(calls, 4);
  read = async () => snapshot(7);
  await studio.refresh();
  assert.deepEqual(studio.get().value?.home, snapshot(7).home);
});

test("a single pending reply during a final Board change recovers without another event", async (t) => {
  const final = snapshot(4);
  final.home = { ...final.home, blocks: [], session: "Closed", engine: null };
  let read = async (): Promise<BoardObservation | null> => snapshot(2);
  const stores = keyedLoad<BoardObservation | null>(() => read(), () => () => {}, reconcileBoard);
  const studio = stores("Build@studio");
  t.after(studio.subscribe(() => {}));
  await new Promise<void>((resolve) => setImmediate(resolve));
  read = async () => { read = async () => final; return null; };
  const repairing = studio.refresh();
  // The close's full Board patch was lost. Its summary watermark detects the missing final observation.
  studio.patch((h) => h && checkBoardWatermark(h, final.home.revision!));
  assert.equal(studio.get().value?.home.revision?.sequence, 2);
  await repairing;
  assert.deepEqual(studio.get().value?.home, final.home);
  assert.strictEqual(checkBoardWatermark(studio.get().value!, final.home.revision!), studio.get().value);
});
