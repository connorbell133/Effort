import assert from "node:assert/strict";
import { test } from "node:test";

test("a legacy mouse sequence at column 101 maps to the targeted Rex mouse event", async t => {
  const transport = await import("./rexTerminal.ts").catch(error => {
    if (error.code === "ERR_MODULE_NOT_FOUND" && error.message.includes("undici")) return null;
    throw error;
  });
  if (!transport) return t.skip("requires mac-app dependencies");
  const { legacyMouseEvent } = transport;
  assert.deepEqual(legacyMouseEvent(Uint8Array.of(27, 91, 77, 32, 133, 35)),
    { action: "press", button: "left", mods: "", x: 100, y: 2 });
  assert.throws(() => legacyMouseEvent(Uint8Array.of(128)), /binary mouse/);
});
