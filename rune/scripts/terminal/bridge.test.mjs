import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { frame, ghostty, restore } from "./bridge.mjs";

const bridge = fileURLToPath(new URL("bridge.mjs", import.meta.url));

test("a host-qualified remote target never starts the local relay", () => {
  const result = spawnSync(process.execPath, [bridge, "studio", "Proof", "session:fixture", "block:fixture"], {
    env: { ...process.env, REX_EFFORT_ENGINE_EXECUTABLE: "/must-not-run" }, encoding: "utf8", timeout: 2000,
  });
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stdout).message, /exact local effort, session and block/);
});

test("Ghostty retains the normal screen behind a snapshot of a full-screen harness", async () => {
  const runtime = await ghostty();
  try {
    const source = runtime.createTerminal({ cols: 40, rows: 8 });
    for (let n = 0; n < 30; n++) source.write(`History ${n} 雪\r\n`);
    source.write("\x1b[?1049h\x1b[2J\x1b[H\x1b[31m雪\x1b[m READY\x1b[?2004h");
    const terminal = runtime.createTerminal();
    restore(terminal, source.snapshot());

    const full = frame(terminal);
    assert.equal(terminal.bufferState().screen, "alternate");
    assert.match(full.lines[0].text, /^雪 READY/);
    const [wide, following] = full.lines[0].runs;
    assert.deepEqual([wide.x, wide.width, following.x], [0, 2, 2]);
    assert.notEqual(wide.fg, following.fg);
    assert.equal(Buffer.from(terminal.paste("a雪")).toString(), "\x1b[200~a雪\x1b[201~");
    assert.deepEqual([...terminal.key({ code: "KeyC", modifiers: 2 })], [3]);

    terminal.write("\x1b[?1049l");
    terminal.scrollToTop();
    const top = frame(terminal);
    assert.equal(top.offset, 0);
    assert.match(top.lines[0].text, /^History 0 雪/);
    const { cellHeightPx, cellWidthPx } = terminal.geometry;
    terminal.pointer({ action: "press", button: "left", x: 1, y: cellHeightPx / 2, forceSelection: true });
    terminal.pointer({ action: "motion", anyButtonPressed: true, x: cellWidthPx * 12, y: cellHeightPx / 2, forceSelection: true });
    terminal.pointer({ action: "release", button: "left", x: cellWidthPx * 12, y: cellHeightPx / 2, forceSelection: true });
    assert.equal(terminal.getSelection({ trim: true }), "History 0 雪");
    assert.ok(frame(terminal).lines[0].runs.some(run => run.bg !== top.background));
  } finally { runtime.dispose(); }
});

test("selection composites the Ghostty highlight and keeps selected glyphs readable", async () => {
  const runtime = await ghostty();
  try {
    const terminal = runtime.createTerminal({ cols: 40, rows: 8 });
    const selection = "Rune 雪 café e\u0301";
    terminal.write(selection);
    const { cellHeightPx, cellWidthPx } = terminal.geometry;
    const point = { button: "left", y: cellHeightPx / 2, forceSelection: true };
    terminal.pointer({ ...point, action: "press", x: 1 });
    terminal.pointer({ ...point, action: "motion", anyButtonPressed: true, x: cellWidthPx * 15 });
    terminal.pointer({ ...point, action: "release", x: cellWidthPx * 15 });
    const exactCopy = () => terminal.getSelection({ format: "plain", unwrap: true, trim: true });
    assert.equal(exactCopy(), selection);

    const first = focused => frame(terminal, focused).lines[0].runs[0];
    const pairs = focused => [first(focused).fg, first(focused).bg];
    assert.deepEqual(pairs(true), [0xc5c8c6, 0x4f5253]);
    assert.deepEqual(pairs(false), [0xc5c8c6, 0x36383a]);

    // An authored color stays intact when it is readable. Equal or nearly equal colors need repair.
    await terminal.setTheme({ selectionBackground: "#f0f0f0", selectionForeground: "#123456" });
    assert.deepEqual(pairs(true), [0x123456, 0xf0f0f0]);
    await terminal.setTheme({ selectionBackground: "#f0f0f0", selectionForeground: "#f0f0f0" });
    assert.deepEqual(pairs(true), [0x000000, 0xf0f0f0]);
    await terminal.setTheme({ selectionBackground: "#555555", selectionForeground: "#585858" });
    assert.deepEqual(pairs(true), [0xffffff, 0x555555]);
    assert.equal(exactCopy(), selection);
  } finally { runtime.dispose(); }
});
