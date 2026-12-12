import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "./args.ts";

test("an option's value may start with a dash when it is text, not a flag", () => {
  const list = "- fix the login redirect\n- add a test";
  assert.equal(parse("new", ["Kid", "--kickoff", list]).kickoff, list);
  assert.equal(parse("kickoff", ["--ack", "-- goal; act"]).ack, "-- goal; act");
  assert.equal(parse("new", ["Kid", "--kickoff=-x"]).kickoff, "-x");
  assert.throws(() => parse("new", ["Kid", "--kickoff", "--from"]), /--kickoff requires a value/);
  assert.throws(() => parse("new", ["Kid", "--kickoff", "-x"]), /--kickoff requires a value/);
  assert.throws(() => parse("new", ["Kid", "--kickoff"]), /--kickoff requires a value/);
});

test("a PR given as #N is a shell comment: without it the command says what is missing", () => {
  assert.throws(() => parse("recorded", []), /missing pr/);
  assert.deepEqual({ ...parse("recorded", ["12", "https://proof"]) }, { pr: "12", url: "https://proof" });
});
