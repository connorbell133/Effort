// EFT-267: effort and burst names are refused or slugged as the New effort form and the Start a burst dialog say.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BURST_NAME_MAX, burstNameProblem, burstSlug, NEW_EFFORT_NAME, NEW_EFFORT_RULE } from "../shared/effort.ts";
import { newEffortArgs } from "../adapters/args.ts";
import { newEffort } from "./launch.ts";

const long = "a".repeat(300);

test("an effort name starts with a letter or digit, as the rule the form shows says", async () => {
  assert.match(NEW_EFFORT_RULE, /starts with a letter or digit/i);
  for (const name of [".", "..", "-", "_x", " x", "a/b", long, "a".repeat(65), "ünï 🚀"]) {
    assert.equal(NEW_EFFORT_NAME.test(name), false, name);
    await assert.rejects(newEffort(name, {}), (e: Error) => e.message.endsWith(NEW_EFFORT_RULE), name);
    assert.throws(() => newEffortArgs({ name, dir: "/tmp" }, []), { message: "name: " + NEW_EFFORT_RULE }, name);
  }
  for (const name of ["a", "1.x", "Payments v2", "a-b_c.d", "a".repeat(64)]) assert.equal(NEW_EFFORT_NAME.test(name), true, name);
});

test("a burst name is at most 64 characters, has no slash, and keeps a letter or digit for its branch", () => {
  assert.equal(burstNameProblem("a".repeat(BURST_NAME_MAX)), null);
  assert.match(burstNameProblem(long)!, /64 characters at most/);
  assert.match(burstNameProblem("a/b")!, /slash/);
  for (const name of [".", "..", "-", "🚀", "   ", "日本"]) assert.match(burstNameProblem(name)!, /letter or digit/, name);
  // Accents are dropped rather than the letters lost: "ünï 🚀" was branch "n" before.
  assert.equal(burstNameProblem("ünï 🚀"), null);
  assert.equal(burstSlug("ünï 🚀"), "uni");
  assert.equal(burstSlug("Ünï 🚀 Café"), "uni-cafe");
  assert.equal(burstSlug("EFT-267 fix names"), "eft-267-fix-names");
  assert.equal(burstSlug("BURST-3"), "burst-3");
  assert.equal(burstSlug("-.."), "");
});
