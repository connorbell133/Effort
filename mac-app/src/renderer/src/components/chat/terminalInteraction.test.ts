import { test } from "node:test";
import assert from "node:assert/strict";
import { terminalInput, focusedFit, resizeFocusedTerminal } from "./terminalInteraction.ts";

test("binary mouse input and oversized pastes leave subsequent text and keys usable", async () => {
  const writes: (string | Uint8Array)[] = [], notices: string[] = [];
  const send = terminalInput(() => true, async text => {
    if (text.length > 1 << 20) throw Error("Oversized paste");
    writes.push(text);
  }, message => { if (message) notices.push(message); });
  await send({ source: "mouse", data: Uint8Array.of(27, 91, 77, 32, 133, 35) });
  await send({ source: "paste", data: new Uint8Array((1 << 20) + 1) });
  await send({ source: "text", data: Buffer.from("é🙂") });
  await send({ source: "key", data: Uint8Array.of(3) });
  assert.deepEqual(writes, [Uint8Array.of(27, 91, 77, 32, 133, 35), "é🙂", "\x03"]);
  assert.deepEqual(notices, ["Oversized paste"]);
});

test("only one focus-out follows a forwarded focus-in when document focus is lost", async () => {
  let focused = true;
  const writes: (string | Uint8Array)[] = [];
  const send = terminalInput(() => focused, async text => { writes.push(text); }, message => { if (message) assert.fail(message); });
  const event = (direction: "I" | "O") => send({ source: "focus", data: Buffer.from("\x1b[" + direction) });
  await event("O");
  await event("I");
  focused = false;
  await event("O");
  await event("O");
  await send({ source: "key", data: Buffer.from("x") });
  assert.deepEqual(writes, ["\x1b[I", "\x1b[O"]);
});

test("blur while a resize is pending drops the queued fit until refocus", async () => {
  let focused = true, count = 0;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const fit = focusedFit(() => focused, async () => { count++; await pending; });
  const first = fit();
  await fit();
  focused = false;
  finish();
  await first;
  assert.equal(count, 1);
  focused = true;
  await fit();
  assert.equal(count, 2);
});

test("size lookup released after blur cannot write to the PTY", async () => {
  let focused = true;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const api = {
    async size() { await gate; return { columns: 120, rows: 25, owned: false, revision: 1, through: 1 }; },
    async resize(): Promise<never> { assert.fail("wrote after blur"); },
  };
  const pending = resizeFocusedTerminal(api, "fixture", 80, 25, () => focused, () => assert.fail("dispatched after blur"));
  focused = false;
  release();
  assert.equal(await pending, undefined);
});
