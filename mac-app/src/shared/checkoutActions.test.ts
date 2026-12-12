import assert from "node:assert/strict";
import { test } from "node:test";
import type { Checkout } from "./effort.ts";
import commands from "../engine/commands.json" with { type: "json" };
import { availableActions, checkoutActionArgs, laneActions } from "./checkoutActions.ts";

const co = (path: string, over: Partial<Checkout> = {}): Checkout => ({
  path, main: "/r", kind: "worktree", branch: "b", head: null, base: "main", base_commit: null, parent: "/r", made_by: "fx",
  writer: null, helpers: [], writers: 0, blocks: [], changes: 0, pr: null, orphan: false, missing: false, ...over,
});

test("only the commands this CLI has are offered", () => {
  assert.deepEqual(availableActions(["checkouts", "abandon"]), ["abandon"]);
  // The table names no command the CLI already has with another meaning.
  for (const id of availableActions(Object.keys(commands))) assert.ok(["fork", "merge-back", "abandon"].includes(id));
});

test("a lane offers what applies to it", () => {
  const all = ["fork", "merge-back", "abandon"];
  assert.deepEqual(laneActions(co("/w"), all).map((a) => a.id), ["fork", "merge-back", "abandon"]);
  assert.deepEqual(laneActions(co("/r", { kind: "main", made_by: null, parent: null }), all).map((a) => a.id), ["fork"]);
  assert.deepEqual(laneActions(co("/w", { parent: null }), all).map((a) => a.id), ["fork", "abandon"]);
  assert.deepEqual(laneActions(co("/w"), ["abandon"]).map((a) => a.id), ["abandon"]);
});

test("arguments come from the effort's own checkout, never the caller", () => {
  const list = [co("/w")];
  assert.deepEqual(checkoutActionArgs("merge-back", "/w", list, ["merge-back"]), ["merge-back", "fx"]);
  assert.deepEqual(checkoutActionArgs("fork", "/w", list, ["fork"], "try-2"), ["fork", "try-2", "--from=/w"]);
  assert.throws(() => checkoutActionArgs("merge-back", "/w", list, []), /not a checkout command/);
  assert.throws(() => checkoutActionArgs("sweep", "/w", list, ["sweep"]), /not a checkout command/);
  assert.throws(() => checkoutActionArgs("abandon", "/elsewhere", list, ["abandon"]), /not a checkout of this effort/);
  assert.throws(() => checkoutActionArgs("fork", "/w", list, ["fork"], "--yes"), /a name/);
  assert.throws(() => checkoutActionArgs("abandon", "/w", [co("/w", { made_by: "-x" })], ["abandon"]), /no burst made/);
});
