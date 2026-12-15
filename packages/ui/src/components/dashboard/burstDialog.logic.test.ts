import assert from "node:assert/strict";
import { test } from "node:test";
import { burstDrafts, checkoutOptions, isSubmitChord, runOptions } from "./burstDialog.logic.ts";

const k = (key: string, mod: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing: boolean }> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mod });

test("isSubmitChord: Cmd+Enter on a Mac, Ctrl+Enter elsewhere, and nothing else", () => {
  assert.equal(isSubmitChord(k("Enter", { metaKey: true }), true), true);
  assert.equal(isSubmitChord(k("Enter", { ctrlKey: true }), false), true);
  assert.equal(isSubmitChord(k("Enter", { ctrlKey: true }), true), false);
  assert.equal(isSubmitChord(k("Enter", { metaKey: true }), false), false);
  assert.equal(isSubmitChord(k("Enter"), true), false, "plain Enter is a newline");
  assert.equal(isSubmitChord(k("Enter", { metaKey: true, shiftKey: true }), true), false);
  assert.equal(isSubmitChord(k("Enter", { metaKey: true, isComposing: true }), true), false, "an IME composition is not a submit");
  assert.equal(isSubmitChord(k("a", { metaKey: true }), true), false);
});

test("burstDrafts keeps a typed task per effort until it is cleared", () => {
  assert.equal(burstDrafts.get("one"), "");
  burstDrafts.set("one", "fix the flaky test\nand say why");
  burstDrafts.set("two", "other");
  assert.equal(burstDrafts.get("one"), "fix the flaky test\nand say why");
  burstDrafts.set("one", "   ");
  assert.equal(burstDrafts.get("one"), "", "a blank task is no draft");
  burstDrafts.clear("two");
  assert.equal(burstDrafts.get("two"), "");
});

test("checkoutOptions and runOptions list every choice with its label", () => {
  assert.deepEqual(checkoutOptions([{ path: "/w/a" }]).map((o) => o.value), ["automatic", "path:/w/a", "new", "directory"]);
  assert.deepEqual(runOptions([{ id: "block:1", name: "pay" }]), [
    { value: ":now", label: "Now" },
    { value: "block:1", label: "After pay is accepted" },
  ]);
});
