import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { TerminalViews } from "./terminalViews.ts";
import type { RexTerminal } from "./rexTerminal.ts";

test("a superseded attach cannot start, send input, or release another window's stream", async () => {
  const views = new TerminalViews();
  const stale = randomUUID(), current = randomUUID();
  const target = { effort: "work", host: "local", block: "block:" + randomUUID() };
  const entries: string[] = [];
  const identity = { block: target.block, session: "session:" + randomUUID() };
  const stream = { identity, close: () => entries.push("closed"), input: (text: string) => entries.push(text) } as unknown as RexTerminal;
  let finish!: (start: () => RexTerminal) => void;
  const pending = new Promise<() => RexTerminal>(resolve => { finish = resolve; });
  const old = views.open(1, stale, target, () => pending);
  assert.deepEqual(await views.open(1, current, target, async t => { assert.deepEqual(t, target); return () => stream; }), identity);
  finish(() => { throw Error("stale transport started"); });
  await assert.rejects(old, /closed/);
  assert.throws(() => views.get(2, current), /closed/);
  assert.throws(() => views.get(1, stale), /closed/);
  views.release(2, current);
  views.release(1, stale);
  await views.get(1, current).input("a");
  views.release(1);
  views.release(1);
  assert.throws(() => views.get(1, current), /closed/);
  assert.deepEqual(entries, ["a", "closed"]);
});
