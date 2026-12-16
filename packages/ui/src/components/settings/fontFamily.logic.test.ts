import assert from "node:assert/strict";
import { test } from "node:test";

import { FONT_FAMILY_MAX, fontFamilyVerdict, type FontProbes } from "./fontFamily.logic.ts";

// A device with Helvetica Neue, Arial, Menlo and a Japanese family; only Menlo is monospaced.
const installed = ["helvetica neue", "arial", "menlo", "ヒラギノ角ゴシック", "my font"];
const probes: FontProbes = {
  available: (family) => family.split(",").some((name) => installed.includes(name.trim().replace(/^["']|["']$/g, "").toLowerCase())),
  monospace: (family) => /menlo/i.test(family),
};
const verdict = (text: string, mono = false) => fontFamilyVerdict(text, mono, probes);

test("one rule for a typed font family: default, applied, or refused with its reason (EFT-294)", () => {
  assert.deepEqual(verdict("   "), { kind: "default" }, "only whitespace is the default font, never a refusal");
  assert.deepEqual(verdict(""), { kind: "default" });
  assert.deepEqual(verdict(" Helvetica Neue, Arial "), { kind: "apply", value: "Helvetica Neue, Arial" });
  assert.deepEqual(verdict('"My Font"'), { kind: "apply", value: '"My Font"' }, "quotes around a whole name");
  assert.deepEqual(verdict("ヒラギノ角ゴシック"), { kind: "apply", value: "ヒラギノ角ゴシック" }, "unicode names");
  assert.deepEqual(verdict("Menlo", true), { kind: "apply", value: "Menlo" });
});

test("each refusal names what is wrong", () => {
  const reason = (text: string, mono = false) => {
    const v = verdict(text, mono);
    assert.equal(v.kind, "refused", text);
    return v.kind === "refused" ? v.reason : "";
  };
  assert.equal(reason("a;b"), "Font names can't contain “;”.");
  assert.equal(reason("}{"), "Font names can't contain “}” or “{”.");
  assert.equal(reason('qa-s1-"}; body{display:none}'), "Font names can't contain “}” or “;” or “{”.");
  assert.equal(reason('"My Font'), "Quotes may only wrap a whole font name, as in \"My Font\".");
  assert.equal(reason("Arial,,Menlo"), "A name is missing between two commas.");
  assert.equal(reason("x".repeat(5000)), `${FONT_FAMILY_MAX} characters at most.`);
  assert.equal(reason("Nope Sans"), "Nope Sans is not installed on this device.");
  assert.equal(reason("ノーフォント"), "ノーフォント is not installed on this device.");
  assert.equal(reason("Arial", true), "Arial is not a monospaced font.");
  assert.match(reason("x".repeat(120)), /^x{40}… is not installed/);
});
