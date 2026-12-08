import assert from "node:assert/strict";
import { test } from "node:test";
import { splitArgs, command, merge, fill, resolveProfile, modelOf } from "./burst.ts";

test("burst combines overrides, custom flag fragments and the unsplit first message", () => {
  const cfg = {
    _home: "/unused",
    finish: { report: "" },
    default: "work",
    profiles: { work: { agent: "c", model: "sonnet", effort: "high", skills: ["one"], x: "a b" } },
    agents: {
      c: {
        cmd: "codex",
        kind: "codex",
        models: "^gpt-",
        default_model: "gpt-test",
        model: "-m {model}",
        effort: "",
        x: "--extra='{x}'",
      },
      a: { cmd: "claude", kind: "claude", models: "sonnet" },
    },
  };
  const p = resolveProfile(cfg, "", ["two"]);
  assert.deepEqual(p.skills, ["one", "two"]);
  assert.equal(modelOf(cfg, p)[0], "gpt-test");
  assert.deepEqual(command(cfg, p, "a $HOME\nb"), ["codex", "-m", "gpt-test", "--extra=a b", "a $HOME\nb"]);
  assert.deepEqual(splitArgs('a \'\' "b\\"c" d\\ e'), ["a", "", 'b"c', "d e"]);
  assert.throws(() => splitArgs("a 'b"));
  assert.deepEqual(merge({ a: { x: true } }, { a: { y: false } }), { a: { x: true, y: false } });
  assert.equal(fill("{i} {other}", { i: 1 }), "1 {other}");
});
