import assert from "node:assert/strict";
import { test } from "node:test";
import { runnable, shellCommand } from "./shellCommand.ts";

test("shell commands: ! and $ prefixes dropped; which blocks get Run", () => {
  assert.equal(shellCommand("! gh pr merge 36 --merge\n"), "gh pr merge 36 --merge");
  assert.equal(shellCommand("$ cd x\n$ ls"), "cd x\nls");
  assert.ok(runnable("! gh pr merge 36 --merge", "text"));
  assert.ok(runnable("pnpm test", "bash"));
  assert.ok(!runnable("const a = 1", "ts"));
  assert.ok(!runnable("", "sh"));
});
