import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TerminalDecoder } from "./terminalDecoder.ts";
import type { TerminalPacket } from "../shared/terminal.ts";

const gespenst = await import("@gespenst/core/headless").catch(error => {
  if (error.code === "ERR_MODULE_NOT_FOUND" && error.message.includes("@gespenst/core")) return null;
  throw error;
});
for (const screen of ["normal", "alternate"]) {
  const snapshot = readFileSync(new URL(`./fixtures/${screen}.snapshot`, import.meta.url));
  const live = Buffer.from("\r\n\x1b[32mgreen\x1b[0m");
  const decode = () => {
    const decoder = new TerminalDecoder(71n);
    const packets: TerminalPacket[] = [];
    const emit = (p: TerminalPacket) => packets.push(p);
    for (let i = 0; i < snapshot.length - 2; i++) decoder.feed(snapshot.subarray(i, i + 1), emit);
    assert.equal(packets.length, 0);
    decoder.feed(Buffer.concat([snapshot.subarray(-2), live, Buffer.from("\x1b_re")]), emit);
    decoder.feed(Buffer.from('x1;71;{"type":"resize","cols":88,"rows":23}\x1b\\'), emit);
    return packets;
  };
  test(`fragmented ${screen} snapshot ends exactly before live VT and signed resize`, () => {
    assert.deepEqual(decode(), [
      { kind: "snapshot", bytes: snapshot }, { kind: "output", bytes: live }, { kind: "grid", columns: 88, rows: 23 },
    ]);
  });
  test(`restores ${screen} cells, palette and live output`, { skip: !gespenst && "requires mac-app dependencies" }, async () => {
    const runtime = await gespenst!.createCoreRuntime({
      wasm: readFileSync(new URL(import.meta.resolve("@gespenst/core/ghostty-vt.wasm"))),
      callbacksWasm: readFileSync(new URL(import.meta.resolve("@gespenst/core/ghostty-callbacks.wasm"))),
    });
    try {
      const term = runtime.createTerminal();
      for (const packet of decode()) {
        if (packet.kind === "snapshot") term.restore(packet.bytes);
        if (packet.kind === "output") term.write(packet.bytes);
      }
      const buffer = term.readBuffer();
      assert.equal(buffer.state.screen, screen);
      assert(buffer.rows.some(r => r.text.includes(screen === "normal" ? "BOOT-PROBE" : "ALT-RESTORE")));
      assert.deepEqual(buffer.rows.find(r => r.text.includes("green"))?.cells[0].foregroundSource, { mode: "palette", value: 2 });
    } finally { runtime.dispose(); }
  });
}
