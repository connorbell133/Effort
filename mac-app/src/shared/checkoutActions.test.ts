import assert from "node:assert/strict";
import { test } from "node:test";
import type { Checkout } from "./effort.ts";
import commands from "../engine/commands.json" with { type: "json" };
import { parse } from "../engine/args.ts";
import { availableActions, checkoutActionArgs, laneActions } from "./checkoutActions.ts";

// A fork, as checkouts.ts assemble gives it: named by `fork`, made from `parent`.
const co = (path: string, over: Partial<Checkout> = {}): Checkout => ({
  path, main: "/r", kind: "worktree", branch: "b", head: null, base: "main", base_commit: null, parent: "/r", made_by: "fx", fork: "fx",
  writer: null, helpers: [], writers: 0, blocks: [], changes: 0, pr: null, orphan: false, missing: false, ...over,
});
const ALL = ["fork", "catch-up", "merge-back", "abandon"];
const ids = (c: Checkout, available = ALL) => laneActions(c, available).map((a) => a.id);

test("only the commands this CLI has are offered", () => {
  assert.deepEqual(availableActions(["checkouts", "abandon"]), ["abandon"]);
  // The table names no command the CLI already has with another meaning.
  for (const id of availableActions(Object.keys(commands))) assert.ok(ALL.includes(id));
  assert.deepEqual(availableActions(Object.keys(commands)), ALL, "this CLI has every lane command");
});

test("a lane offers what applies to it", () => {
  assert.deepEqual(ids(co("/w")), ALL);
  assert.deepEqual(ids(co("/r", { kind: "main", made_by: null, fork: null, parent: null, base: null })), ["fork"]);
  assert.deepEqual(ids(co("/w", { parent: null })), ["fork", "catch-up", "abandon"], "forked from a ref: no parent to merge back into");
  assert.deepEqual(ids(co("/w"), ["abandon"]), ["abandon"]);
  // A burst's own worktree (burst --repo) is no fork: it goes up as a PR, and is abandoned by the burst's name.
  assert.deepEqual(ids(co("/w", { fork: null })), ["fork", "catch-up", "abandon"]);
  // The effort's own checkout is nobody's to merge back or abandon.
  assert.deepEqual(ids(co("/w", { fork: null, made_by: "Orchestrator", own: true })), ["fork", "catch-up"]);
  // A worktree made outside Effort has no recorded base, and a folder is no checkout.
  assert.deepEqual(ids(co("/w", { fork: null, made_by: null, base: null, parent: null })), ["fork"]);
  assert.deepEqual(ids(co("/w", { missing: true })), []);
});

test("arguments come from the effort's own checkout, never the caller", () => {
  const list = [co("/w")];
  assert.deepEqual(checkoutActionArgs("merge-back", "/w", list, ["merge-back"]), ["merge-back", "fx"]);
  assert.deepEqual(checkoutActionArgs("fork", "/w", list, ["fork"], "try-2"), ["fork", "try-2", "--from=/w"]);
  assert.deepEqual(checkoutActionArgs("catch-up", "/w", list, ["catch-up"]), ["catch-up", "/w"]);
  // A fork made by `burst --fork` for a block of another name is merged back and abandoned by the fork's name.
  const named = [co("/w", { made_by: "BURST-3", fork: "side" })];
  assert.deepEqual(checkoutActionArgs("merge-back", "/w", named, ["merge-back"]), ["merge-back", "side"]);
  assert.deepEqual(checkoutActionArgs("abandon", "/w", named, ["abandon"]), ["abandon", "side"]);
  assert.deepEqual(checkoutActionArgs("abandon", "/w", [co("/w", { fork: null, made_by: "BURST-3" })], ["abandon"]), ["abandon", "BURST-3"]);
  assert.throws(() => checkoutActionArgs("merge-back", "/w", [co("/w", { fork: null })], ["merge-back"]), /does not apply/);
  assert.throws(() => checkoutActionArgs("merge-back", "/w", list, []), /not a checkout command/);
  assert.throws(() => checkoutActionArgs("sweep", "/w", list, ["sweep"]), /not a checkout command/);
  assert.throws(() => checkoutActionArgs("abandon", "/elsewhere", list, ["abandon"]), /not a checkout of this effort/);
  assert.throws(() => checkoutActionArgs("fork", "/w", list, ["fork"], "--yes"), /a name/);
  assert.throws(() => checkoutActionArgs("abandon", "/w", [co("/w", { fork: "-x" })], ["abandon"]), /no fork or burst made/);
});

test("every lane action's arguments are ones the CLI's own parser takes for that command", () => {
  const c = co("/w/app-fx");
  const read = (id: string, name?: string) => {
    const [cmd, ...rest] = checkoutActionArgs(id, c.path, [c], ALL, name);
    return parse(cmd!, rest);
  };
  assert.deepEqual([read("fork", "try-2").name, read("fork", "try-2").from], ["try-2", "/w/app-fx"]);
  assert.equal(read("merge-back").name, "fx");
  assert.equal(read("catch-up").checkout, "/w/app-fx");
  assert.equal(read("abandon").name, "fx");
});
