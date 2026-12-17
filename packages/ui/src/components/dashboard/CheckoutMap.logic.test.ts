import assert from "node:assert/strict";
import { test } from "node:test";
import type { Checkout, EffortHome, EffortSummary } from "../../shared/effort";
import { mapLanes, mapRows } from "../../shared/checkoutMap.ts";
import { dot, gutters, homeSource, mapEfforts } from "./CheckoutMap.logic.ts";

const co = (path: string, over: Partial<Checkout> = {}): Checkout => ({
  path, main: "/r", kind: path === "/r" ? "main" : "worktree", branch: null, head: null, base: "main", base_commit: null, parent: null,
  made_by: null, writer: null, helpers: [], writers: 0, blocks: [], changes: 0, pr: null, orphan: false, missing: false, ...over,
});

test("homeSource: an open ask makes its block need you", () => {
  const home = { name: "a", host: "local", checkouts: [co("/r")], blocks: [], prs: [],
    inbox: [{ id: "1", kind: "ask", block: "b:1" }, { id: "2", kind: "done", block: "b:2" }] } as unknown as EffortHome;
  assert.deepEqual(homeSource(home).asks, ["b:1"]);
  assert.deepEqual(homeSource({ ...home, checkouts: undefined }).checkouts, []);
});

test("mapEfforts: the whole project on this host, live, this effort first; alone without a project", () => {
  const s = (name: string, over: Partial<EffortSummary> = {}) => ({ name, host: "local", projectKey: "p", live: true, archived: null, ...over }) as EffortSummary;
  const all = [s("b"), s("a"), s("gone", { live: false }), s("old", { archived: "2026" }), s("far", { host: "studio" }), s("other", { projectKey: "q" })];
  assert.deepEqual(mapEfforts("a", "local", all), ["a", "b"]);
  // A host that stops answering is away, not gone: its efforts stay on the map.
  assert.deepEqual(mapEfforts("a", "local", [s("a"), s("b", { live: false, away: true })]), ["a", "b"]);
  assert.deepEqual(mapEfforts("x", "local", [s("x", { projectKey: undefined })]), ["x"]);
  assert.deepEqual(mapEfforts("x", "local", null), ["x"]);
});

test("gutters: rails where a lane above has more below, a dashed elbow off a base, a solid one for a fork", () => {
  const lanes = mapLanes([{ effort: "a", checkouts: [co("/r"), co("/w/a"), co("/w/a2", { parent: "/w/a" }), co("/w/b")], blocks: [], prs: [], asks: [] }]);
  const rows = mapRows(lanes);
  assert.deepEqual(rows.map((r) => (r.kind === "lane" ? r.lane.name : "fold")), ["r", "a", "a2", "b"]);
  const g = gutters(rows);
  assert.deepEqual(g[0], { width: 1, rails: [], elbow: null, node: 0, down: true });
  assert.deepEqual(g[1], { width: 2, rails: [], elbow: { column: 0, through: true, dashed: true }, node: 1, down: true });
  assert.deepEqual(g[2], { width: 3, rails: [0], elbow: { column: 1, through: false, dashed: false }, node: 2, down: false });
  assert.deepEqual(g[3], { width: 2, rails: [], elbow: { column: 0, through: false, dashed: true }, node: 1, down: false });
});

test("dot: shape and words carry the state; helpers are outlined; only working pulses", () => {
  assert.deepEqual(dot({ state: "working", role: "writer" }), { shape: "circle", tone: "text-info", label: "working, writer", pulse: true, outlined: false });
  assert.equal(dot({ state: "needs-you", role: "writer" }).shape, "triangle");
  assert.equal(dot({ state: "needs-you", role: "writer" }).tone, "text-warning");
  assert.equal(dot({ state: "idle", role: "helper" }).shape, "ring");
  assert.equal(dot({ state: "idle", role: "helper" }).outlined, true);
  assert.equal(dot({ state: "done", role: "helper" }).pulse, false);
});
