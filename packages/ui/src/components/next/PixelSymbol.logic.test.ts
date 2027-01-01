import assert from "node:assert/strict";
import { test } from "node:test";
import { PIXEL_FRAMES, pixelCells, type PixelKind } from "./PixelSymbol.logic.ts";

const count = (path: string) => path.split("M").length - 1;
const KINDS: PixelKind[] = ["burst", "effort", "lead"];

test("a still status is one solid shape; the lane is six full rows", () => {
  const lane = pixelCells("effort", "waiting");
  assert.equal(count(lane.on), 48);
  assert.equal(lane.off, "");
  for (const kind of KINDS) assert.equal(pixelCells(kind, "idle").on, pixelCells(kind, "asks").on);
});

test("failed cuts both diagonals of the middle four by four cells", () => {
  for (const kind of KINDS)
    assert.equal(count(pixelCells(kind, "failed").on), count(pixelCells(kind, "waiting").on) - 8);
  assert.ok(!pixelCells("effort", "failed").on.includes("M6 6h"));
  assert.ok(pixelCells("effort", "failed").on.includes("M2 2h"));
});

test("every running frame splits the whole shape into lit and unlit cells, and the frames move", () => {
  for (const kind of KINDS) {
    const whole = count(pixelCells(kind, "waiting").on);
    const frames = Array.from({ length: PIXEL_FRAMES }, (_, frame) => pixelCells(kind, "running", frame));
    for (const f of frames) {
      assert.equal(count(f.on) + count(f.off), whole);
      assert.ok(count(f.on) > 0 && count(f.off) > 0);
    }
    assert.equal(new Set(frames.map((f) => f.on)).size, PIXEL_FRAMES);
  }
});
