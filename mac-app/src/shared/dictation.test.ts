import assert from "node:assert/strict";
import { test } from "node:test";
import { FORCE_SECONDS, hasSpeech, insertDictated, pcmBase64, Resampler, SAMPLE_RATE, Segmenter } from "./dictation.ts";

const chunk = (ms: number, level: number) => Float32Array.from({ length: (SAMPLE_RATE * ms) / 1000 }, (_, i) => Math.sin(i / 5) * level * 1.414);
const feed = (s: Segmenter, ms: number, level: number) => {
  const out: Float32Array[] = [];
  for (let t = 0; t < ms; t += 8) out.push(...s.feed(chunk(8, level)));
  return out;
};

test("a segment closes at a pause after 2 s of speech, not before", () => {
  const s = new Segmenter();
  assert.equal(feed(s, 1000, 0.2).length, 0);
  assert.equal(feed(s, 700, 0).length, 0); // a pause, but only 1.7 s long
  assert.equal(feed(s, 1000, 0.2).length, 0);
  const out = feed(s, 650, 0);
  assert.equal(out.length, 1);
  assert.ok(Math.abs(out[0]!.length / SAMPLE_RATE - 3.3) < 0.05);
  assert.equal(s.flush(), null); // quiet only: nothing to send
});

test("long speech is cut at 28 s; quiet is dropped; the quiet run is counted for the auto-stop", () => {
  const s = new Segmenter();
  const out = feed(s, 29_000, 0.2);
  assert.equal(out.length, 1);
  assert.ok(Math.abs(out[0]!.length / SAMPLE_RATE - FORCE_SECONDS) < 0.01);
  const q = new Segmenter();
  assert.equal(feed(q, 30_000, 0.001).length, 0);
  assert.ok(q.quietSince / SAMPLE_RATE >= 29.9);
  feed(q, 100, 0.2);
  assert.equal(q.quietSince, 0);
  assert.ok(Math.abs(q.flush()!.length / SAMPLE_RATE - 2.1) < 0.01); // the quiet after the forced cut, then the speech
  assert.equal(q.flush(), null);
  feed(q, 100, 0.2);
  assert.equal(q.flush(), null); // 0.1 s: too short to send
});

test("hasSpeech: silence and hiss are not speech", () => {
  assert.equal(hasSpeech(chunk(2000, 0)), false);
  assert.equal(hasSpeech(chunk(2000, 0.002)), false);
  assert.equal(hasSpeech(chunk(2000, 0.1)), true);
});

test("pcmBase64 is 16-bit little-endian, clipped", () => {
  const b = Buffer.from(pcmBase64(Float32Array.from([0, 1, -1, 2, 0.5])), "base64");
  assert.deepEqual([...new Int16Array(b.buffer, b.byteOffset, 5)], [0, 32767, -32767, 32767, 16383]);
});

test("insertDictated spaces the text from its neighbours and puts the caret after it", () => {
  assert.deepEqual(insertDictated("", 0, 0, " Hello. "), { value: "Hello.", caret: 6 });
  assert.deepEqual(insertDictated("Note:", 5, 5, "run it"), { value: "Note: run it", caret: 12 });
  assert.deepEqual(insertDictated("a b", 1, 1, "x"), { value: "a x b", caret: 3 });
  assert.deepEqual(insertDictated("a XX b", 2, 4, "y"), { value: "a y b", caret: 3 });
  assert.deepEqual(insertDictated("keep", 4, 4, "  "), { value: "keep", caret: 4 });
});

test("Resampler: 48 kHz to 16 kHz across chunk edges keeps the count and the wave", () => {
  const r = new Resampler(48_000);
  const wave = (i: number) => Math.sin((2 * Math.PI * 440 * i) / 48_000);
  const out: number[] = [];
  for (let c = 0; c < 100; c++) out.push(...r.push(Float32Array.from({ length: 128 }, (_, i) => wave(c * 128 + i))));
  assert.ok(Math.abs(out.length - (100 * 128) / 3) <= 1);
  for (let j = 0; j < out.length; j += 97) assert.ok(Math.abs(out[j]! - wave(j * 3)) < 1e-6, `sample ${j}`);
  const same = new Resampler(16_000);
  const c = new Float32Array([1, 2]);
  assert.equal(same.push(c), c);
});
