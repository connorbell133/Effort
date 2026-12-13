import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TerminalDecoder } from "./terminalDecoder.ts";
import type { TerminalPacket } from "../../../../engine/node/src/shared/terminal.ts";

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
    decoder.feed(Buffer.from('x1;71;{"type":"resize","cols":88,"rows":23,"owner":"another client"}\x1b\\'), emit);
    return packets;
  };
  test(`fragmented ${screen} snapshot ends exactly before live VT and signed resize`, () => {
    assert.deepEqual(decode(), [
      { kind: "snapshot", bytes: snapshot }, { kind: "output", bytes: live }, { kind: "grid", columns: 88, rows: 23, owned: true },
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

test("last cell, cursor, mouse report and scrollback agree on narrow and wide Rex grids", {
  skip: !gespenst && "requires mac-app dependencies",
}, async () => {
  const runtime = await gespenst!.createCoreRuntime({
    wasm: readFileSync(new URL(import.meta.resolve("@gespenst/core/ghostty-vt.wasm"))),
    callbacksWasm: readFileSync(new URL(import.meta.resolve("@gespenst/core/ghostty-callbacks.wasm"))),
  });
  try {
    for (const [cols, rows] of [[57, 21], [173, 53]]) {
      const terminal = runtime.createTerminal({ cols, rows, cellWidthPx: 15, cellHeightPx: 32 });
      terminal.write("scrollback\r\n".repeat(rows + 10));
      terminal.scrollToTop();
      assert.equal(terminal.bufferState().viewportY, 0);
      terminal.scrollToBottom();
      assert(terminal.bufferState().viewportY > 0);
      terminal.write("\x1b[?1049h");
      for (const screen of ["alternate", "normal"]) {
        if (screen === "normal") terminal.write("\x1b[?1049l");
        terminal.write(`\x1b[${rows};1HL\x1b[${rows};${cols}HR\x1b[${rows};${cols}H\x1b[?1000h\x1b[?1006h`);
        const state = terminal.bufferState();
        assert.equal(state.screen, screen);
        assert.deepEqual([state.cursorX, state.cursorY], [cols - 1, rows - 1]);
        if (screen === "alternate") assert.equal(state.scrollbackRows, 0);
        const last = terminal.readBuffer().rows.at(-1)!;
        assert.equal(last.cells[0].text, "L");
        assert.equal(last.cells[cols - 1].text, "R");
        const click = terminal.pointer({ action: "press", button: "left", x: (cols - 0.5) * 15, y: (rows - 0.5) * 32 });
        assert.equal(Buffer.from(click.data).toString(), `\x1b[<0;${cols};${rows}M`);
        terminal.pointer({ action: "release", button: "left", x: (cols - 0.5) * 15, y: (rows - 0.5) * 32 });
      }
      terminal.dispose();
    }
  } finally { runtime.dispose(); }
});
