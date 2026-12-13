import { test } from "node:test";
import assert from "node:assert/strict";
import { terminalFrame } from "./terminalFrame.ts";

test("reveal follows the draw for this layout and revokes on a late geometry change", async t => {
  let next: FrameRequestCallback | undefined, finish!: () => void, geometry = "A";
  for (const [name, value] of Object.entries({
    requestAnimationFrame: (cb: FrameRequestCallback) => { next = cb; return 1; },
    cancelAnimationFrame: () => { next = undefined; },
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => before ? Object.defineProperty(globalThis, name, before) : Reflect.deleteProperty(globalThis, name));
  }
  const tick = () => { const cb = next; next = undefined; cb?.(0); };
  let completed = false;
  const displayed: boolean[] = [];
  const gate = terminalFrame(() => geometry, () => new Promise(resolve => { finish = resolve; }),
    visible => displayed.push(visible), error => assert.fail(String(error)), () => completed);
  gate.update(true);
  geometry = "B";
  gate.update(true);
  finish(); await Promise.resolve(); tick();
  assert.deepEqual(displayed, []);
  finish(); await Promise.resolve(); tick();
  assert.equal(gate.ready(), false);
  tick(); assert.equal(gate.ready(), false);
  completed = true; gate.painted();
  tick(); tick(); assert.equal(gate.ready(), true);
  geometry = "";
  assert.equal(gate.ready(), false);
  assert.deepEqual(displayed, [true, false]);
  geometry = "C";
  gate.update(true);
  gate.close();
  finish(); await Promise.resolve(); tick();
  assert.deepEqual(displayed, [true, false]);
});
