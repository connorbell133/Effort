import assert from "node:assert/strict";
import { test } from "node:test";
import { patchHome, patchSummaries } from "./effort.ts";
import * as fixtures from "./fixtures.ts";

test("patchHome applies each kind of patch serve pushes, and only to its own effort", () => {
  const home = fixtures.board("Demo");
  const b = home.blocks[0]!;
  const one = patchHome(home, { effort: home.name, block: b.id, fields: { state: "blocked" } })!;
  assert.equal(one.blocks[0]!.state, "blocked");
  assert.equal(home.blocks[0]!.state, b.state); // never in place: React sees a new value
  assert.deepEqual(patchHome(home, { effort: home.name, prs: [] })!.prs, []);
  assert.equal(patchHome(home, { effort: home.name, fields: { engine: "board" } })!.engine, "board");
  const fresh = { ...home, blocks: [] };
  assert.equal(patchHome(home, { effort: home.name, home: fresh }), fresh);
  assert.equal(patchHome(home, { effort: "other", prs: [] }), home);
  assert.equal(patchHome(home, { effort: home.name, block: "block:gone", fields: {} }), null); // stale: load again
});

test("patchSummaries replaces an effort's row or adds it", () => {
  const list = fixtures.portfolio;
  const s = { ...list[0]!, needs_you: 9 };
  assert.equal(patchSummaries(list, s)[0]!.needs_you, 9);
  assert.equal(patchSummaries(list, s).length, list.length);
  assert.equal(patchSummaries(list, { ...s, name: "new" }).length, list.length + 1);
});
