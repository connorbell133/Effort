import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatMessage } from "./effort";
import { isActionRow, placeActions, validAction } from "./effortActions.logic.ts";

const T = (s: number) => `2026-12-07T10:00:${String(s).padStart(2, "0")}.000Z`;
const ME = "block:me";
const burst = { action: "burst", effort: "e", at: T(11), by: ME, block: "block:1", name: "a", profile: "backend", harness: "claude",
  branch: "a", dir: "/wt/a", brief: "/b/a.md", report: "/r/a.md", task: "do" };
const send = (at: number, by: string | null, name = "a") => ({ action: "send", effort: "e", at: T(at), by, block: "block:1", name, text: "go" });
const call = (id: string, at: number, done?: number): ChatMessage =>
  ({ id, role: "tool", text: "Bash", at: T(at), tool: { name: "Bash", input: "{}", output: "", ...(done === undefined ? {} : { done: T(done) }) } });
const say = (id: string, at: number): ChatMessage => ({ id, role: "assistant", text: id, at: T(at) });
const shape = (ms: ChatMessage[]) => ms.map((m) => (isActionRow(m) ? `card:${m.tool!.actions![0]!.action}` : m.tool?.actions ? `${m.id}+${m.tool.actions.map((a) => a.action).join(",")}` : m.id));

test("an action attaches to the call of this block whose run holds its time, whatever that call printed", () => {
  const chat = [say("hi", 1), call("c1", 10, 12), call("c2", 13, 20), say("ok", 21)];
  // c2's output was thrown away (>/dev/null): the card still lands on it
  assert.deepEqual(shape(placeActions(chat, [{ ...burst, at: T(15) }, send(16, ME)], ME, false, true)), ["hi", "c1", "c2+burst,send", "ok"]);
  assert.deepEqual(shape(placeActions(chat, [burst], ME, false, true)), ["hi", "c1+burst", "c2", "ok"]);
  // parallel calls, results written together: the Bash holds it, not the Read started after it
  const read: ChatMessage = { ...call("r", 14, 20), tool: { name: "Read", input: "{}", output: "", done: T(20) } };
  assert.deepEqual(shape(placeActions([call("c", 13, 19), read], [send(18, ME)], ME, false, true)), ["c+send", "r"]);
  // still running: its run is open
  assert.deepEqual(shape(placeActions([call("c3", 30)], [send(59, ME)], ME, false, true)), ["c3+send"]);
});

test("one action, one card: never on a second call, never also a row; another block's is not here", () => {
  const chat = [call("c1", 10, 20), call("c2", 12, 14)]; // overlapping runs: the latest-started holds it
  const out = placeActions(chat, [send(13, ME), send(13, "block:other")], ME, false, true);
  assert.deepEqual(shape(out), ["c1", "c2+send"]);
  assert.equal(out.flatMap((m) => m.tool?.actions ?? []).length, 1);
});

test("with no call to hold it, an action is a row at its time; the orchestrator's chat also has the app's and the Board's", () => {
  const chat = [say("a", 10), say("b", 30)];
  assert.deepEqual(shape(placeActions(chat, [send(20, ME)], ME, false, true)), ["a", "card:send", "b"]);
  assert.deepEqual(shape(placeActions(chat, [send(20, "app"), send(5, null), send(40, "board")], ME, true, true)),
    ["card:send", "a", "card:send", "b", "card:send"]);
  assert.deepEqual(shape(placeActions(chat, [send(20, "app")], ME, false, true)), ["a", "b"]); // not an orchestrator: not its
});

test("an action from before the loaded page waits for the earlier one; garbage is skipped", () => {
  const chat = [say("a", 10), call("c", 20, 25)];
  assert.deepEqual(shape(placeActions(chat, [send(5, ME), send(5, "app")], ME, true, false)), ["a", "c"]);
  assert.deepEqual(shape(placeActions(chat, [send(5, ME)], ME, true, true)), ["card:send", "a", "c"]);
  assert.deepEqual(shape(placeActions(chat, [null, "x", { ...send(22, ME), at: "soon" }, { action: "send", effort: "e" }], ME, true, true)), ["a", "c"]);
  assert.equal(placeActions(chat, undefined, ME, true, true), chat); // nothing to place: the same array
});

test("each action's fields, strings capped, lists of the wrong shape dropped", () => {
  const e = { effort: "e", at: T(1), by: null };
  assert.equal(validAction(null), null);
  assert.equal(validAction([burst]), null);
  assert.equal(validAction({ ...burst, effort: 3 }), null);
  assert.equal(validAction({ ...burst, at: undefined }), null);
  assert.equal(validAction({ action: "explode", ...e }), null);
  assert.deepEqual(validAction(burst), burst);
  assert.deepEqual(validAction({ action: "send", ...e, by: 7, block: "b:1", name: "a", text: "x".repeat(5000) }), {
    ...e, action: "send", block: "b:1", name: "a", text: "x".repeat(2000),
  });
  assert.deepEqual(
    validAction({ action: "sweep", ...e, retired: [{ block: "b:1", name: "r" }, "junk"],
      removed: [{ path: "/wt/b", branch: "b", pr: 3 }], kept: [{ path: "/wt/c", reason: "dirty" }, { reason: "no path" }] }),
    { ...e, action: "sweep", retired: [{ block: "b:1", name: "r" }], removed: [{ path: "/wt/b", branch: "b", pr: 3 }],
      kept: [{ path: "/wt/c", reason: "dirty" }], forgotten: [] },
  );
  assert.deepEqual(validAction({ action: "note", ...e, cleared: 2 }), { ...e, action: "note", cleared: 2 });
  assert.equal(validAction({ action: "note", ...e }), null);
  assert.deepEqual(validAction({ action: "retire", ...e, block: "b:1", name: "r", cut: true }), {
    ...e, cut: true, action: "retire", block: "b:1", name: "r", screen: null,
  });
  assert.deepEqual(validAction({ action: "archive", ...e, session: "S", closed: [{ block: "b:1", name: "a" }] }), {
    ...e, action: "archive", session: "S", closed: [{ block: "b:1", name: "a" }],
  });
  assert.deepEqual(validAction({ action: "new", ...e, session: "P v2", path: "/e/P.json", repo: "/r" }), {
    ...e, action: "new", session: "P v2", path: "/e/P.json", repo: "/r",
  });
});

const signal = (action: "done" | "ask", at: number, by: string, name: string, text: string) => ({ action, effort: "e", at: T(at), by, block: by, name, text });
const notices = { done: "DONE {name}: {what}", ask: "ASK {name}: {what}" };
const typed = (id: string, at: number, text: string): ChatMessage => ({ id, role: "user", text, at: T(at) });

test("a signal is a card: on the call that ran `rex-effort done` in its own chat, a row in the orchestrator's", () => {
  const done = signal("done", 15, ME, "me", "/r/me.md");
  assert.deepEqual(validAction({ ...done, via: "screen" }), { ...done, via: "screen" });
  assert.deepEqual(validAction(done), { ...done, via: null });
  assert.equal(validAction({ ...done, text: 3 }), null);
  assert.deepEqual(shape(placeActions([call("c", 14, 16)], [done], ME, false, true)), ["c+done"]);
  // the orchestrator: another block's signal is a row at its time; the line the engine typed for it is not shown again
  const chat = [say("a", 10), typed("n", 17, "DONE me: /r/me.md\n"), typed("own", 18, "DONE me: /r/me.md, I think"), say("b", 20)];
  assert.deepEqual(shape(placeActions(chat, [done], "block:orch", true, true, notices)), ["a", "card:done", "own", "b"]);
  // without the templates (a closed effort) the typed line stays a message; a block's own chat never hides one
  assert.deepEqual(shape(placeActions(chat, [done], "block:orch", true, true)), ["a", "card:done", "n", "own", "b"]);
  assert.deepEqual(shape(placeActions(chat, [done], "block:x", false, true, notices)), shape(chat));
  // one signal, one card: an ask, the user's own templates
  const ask = signal("ask", 30, "block:b", "b", "which db?");
  const own = { done: "✅ [{name}] {what}", ask: "❓ [{name}] {what}" };
  const out = placeActions([typed("q", 31, "❓ [b] which db?")], [ask], "block:orch", true, true, own);
  assert.deepEqual(shape(out), ["card:ask"]);
});

test("an interrupted call (no result, then the human spoke) holds nothing after that: an earlier page cannot take a card from its row", () => {
  const human: ChatMessage = { id: "u", role: "user", text: "stop", at: T(20) };
  const page = [say("a", 30), say("b", 50)];
  const row = shape(placeActions(page, [send(40, ME)], ME, false, false));
  assert.deepEqual(row, ["a", "card:send", "b"]);
  assert.deepEqual(shape(placeActions([call("dead", 10), human, ...page], [send(40, ME)], ME, false, true)), ["dead", "u", ...row]);
});

test("a recorded sender owns the command and the recipient gets an incoming row", () => {
  const source = { host: "local", effort: "child", block: ME };
  const incoming = { ...send(12, null), source };
  const chat = [call("unrelated", 10, 20)];
  assert.deepEqual(shape(placeActions(chat, [incoming], incoming.block, false, true)), ["unrelated", "card:send"]);
  const outgoing = { ...incoming, by: ME };
  assert.deepEqual(shape(placeActions(chat, [outgoing], ME, false, true)), ["unrelated+send"]);
  assert.deepEqual(validAction(incoming), incoming);
  assert.equal(Object.hasOwn(validAction({ ...incoming, source: { effort: "child", block: ME } })!, "source"), false);
});
