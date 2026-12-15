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

test("dash-led text with a space in it is text, not an option, wherever it stands", () => {
  assert.deepEqual(parse("record-blocked", ["12", "- no server"]).text, ["- no server"]);
  assert.deepEqual(parse("ask", ["-- which one = the first?"]).text, ["-- which one = the first?"]);
  assert.deepEqual(parse("done", ["- all green"]).text, ["- all green"]);
  assert.equal(parse("note", ["- a note"]).text, "- a note");
  assert.equal(parse("burst", ["--name=two words", "- do it"]).name, "two words");
  assert.throws(() => parse("ask", ["-x"]), /unknown option: -x/);
  assert.throws(() => parse("ask", ["--nmae=two words"]), /unknown option: --nmae/);
});

test("burst --holds: not given is undefined (a replacement inherits), given empty is empty (it drops them)", () => {
  assert.equal(parse("burst", ["x"]).holds, undefined);
  assert.equal(parse("burst", ["x", "--holds", ""]).holds, "");
  assert.equal(parse("burst", ["x", "--holds="]).holds, "");
});

test("a PR given as #N is a shell comment: without it the command says what is missing", () => {
  assert.throws(() => parse("recorded", []), /missing pr/);
  assert.deepEqual({ ...parse("recorded", ["12", "https://proof"]) }, {
    pr: "12", url: "https://proof", request_id: undefined,
  });
  assert.equal(parse("recorded", ["12", "https://proof", "--request-id", "original"]).request_id, "original");
});
