import { projectConfigArgs } from "./args.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { burstArgs, burstCheckArgs, effortArg, skillFlags, newEffortArgs, noteArgs, sendArgs, upkeepArgs } from "./args.ts";

test("a burst request maps to flags, unset ones left out, the task after --", () => {
  assert.throws(() => burstArgs("../other", { task: "hello" }));
  assert.deepEqual(burstArgs("Mac app", { task: "-x looks like a flag" }), ["-e", "Mac app", "burst", "--from-orchestrator", "--approved", "--", "-x looks like a flag"]);
  assert.deepEqual(burstArgs("e", { task: "t", profile: "researcher", dir: "/tmp/d", name: "n", parent: "block:1", base: "", repo: undefined }), [
    "-e", "e", "burst", "--from-orchestrator", "--approved", "--profile", "researcher", "--dir", "/tmp/d", "--name", "n", "--parent", "block:1", "--", "t",
  ]);
});

test("effort names from the bridge are never a path or a flag", () => {
  assert.equal(effortArg("Mac-app"), "Mac-app");
  assert.equal(effortArg("Mac app"), "Mac app");
  for (const bad of ["/etc/x.json", "../x", "a/b.json", "-e", "", 3, null]) assert.throws(() => effortArg(bad), String(bad));
});

test("a note goes after --, trimmed; empty or huge ones are refused", () => {
  assert.deepEqual(noteArgs("e", "  --clear 1 "), ["-e", "e", "note", "--json", "--", "--clear 1"]);
  for (const bad of ["", "   ", "x".repeat(4001), 7]) assert.throws(() => noteArgs("e", bad));
  assert.throws(() => noteArgs("/x.json", "hi"));
});

test("a new effort: a plain label, an absolute dir, and a ready harness with one of its models and levels", () => {
  const targets = [
    { agent: "claude", kind: "claude" as const, models: [{ id: "opus", label: "Opus", description: "" }], efforts: ["low", "high"] },
    { agent: "codex", kind: "codex" as const, models: [{ id: "gpt-test", label: "Example model", description: "" }], efforts: [] },
  ];
  assert.deepEqual(newEffortArgs({ name: "Pay v2", dir: "/fixture/home/repo" }, targets), ["new", "--json", "--repo", "/fixture/home/repo", "--", "Pay v2"]);
  assert.deepEqual(newEffortArgs({ name: "p", dir: "/r", agent: "claude", model: "opus", effort: "high" }, targets), [
    "new", "--json", "--repo", "/r", "--agent", "claude", "--model", "opus", "--effort-level", "high", "--", "p",
  ]);
  assert.deepEqual(newEffortArgs({ name: "p", dir: "/r", agent: "codex" }, targets), ["new", "--json", "--repo", "/r", "--agent", "codex", "--", "p"]);
  for (const name of ["", " p", "a/b", "-x", ".x", "x".repeat(65), 1]) assert.throws(() => newEffortArgs({ name, dir: "/r" }, targets), String(name));
  for (const dir of ["repo", "~/repo", "", undefined]) assert.throws(() => newEffortArgs({ name: "p", dir }, targets), String(dir));
  // a raw command, a harness that is not ready, a flag: never reach the CLI's --agent (it also runs raw commands)
  for (const agent of ["sh", "--agent=sh", "opencode", "", null, {}]) assert.throws(() => newEffortArgs({ name: "p", dir: "/r", agent }, targets), String(agent));
  for (const model of ["gpt-test", "--help", "opus x", 1]) assert.throws(() => newEffortArgs({ name: "p", dir: "/r", agent: "claude", model }, targets), String(model));
  for (const effort of ["max", "-x", "high\n"]) assert.throws(() => newEffortArgs({ name: "p", dir: "/r", agent: "claude", effort }, targets), effort);
  assert.throws(() => newEffortArgs({ name: "p", dir: "/r", model: "opus" }, targets));
  assert.throws(() => newEffortArgs(null, targets));
});

test("a message goes to a block id, after --, multi-line and flag-like text kept as is", () => {
  const id = "block:00000000-0000-4000-8000-000000000004";
  assert.deepEqual(sendArgs(id, "-x\nline two"), ["send", "-b", id, "--", "-x\nline two"]);
  assert.deepEqual(sendArgs(id, "/compact"), ["send", "-b", id, "--", "/compact"]);
  for (const bad of ["-S", "Orchestrator", "", 3]) assert.throws(() => sendArgs(bad, "hi"), String(bad));
  assert.throws(() => sendArgs(id, "a\0b"));
});

test("upkeep acts only on an explicit request to apply the changes", () => {
  assert.deepEqual(upkeepArgs("Mac app", "archive", true), ["-e", "Mac app", "archive", "--json"]);
  assert.deepEqual(upkeepArgs("Mac app", "sweep", false, ["--skip=one"]), ["-e", "Mac app", "sweep", "--json", "--yes", "--skip=one"]);
  for (const dry of [undefined, null, 0, "false"]) assert.throws(() => upkeepArgs("Mac app", "retire", dry));
});

test("run-only skills cross as --flag=VALUE, and a check starts nothing", () => {
  assert.deepEqual(burstArgs("e", { task: "t", skills: ["/s/proof", "-x"], without: ["lint"] }), [
    "-e", "e", "burst", "--from-orchestrator", "--approved", "--skill=/s/proof", "--skill=-x", "--without-skill=lint", "--", "t",
  ]);
  assert.deepEqual(burstCheckArgs("e", { profile: "ui", dir: "/d", without: ["lint"] }), [
    "-e", "e", "burst", "--from-orchestrator", "--approved", "--profile", "ui", "--dir", "/d", "--without-skill=lint", "--check",
  ]);
  for (const bad of ["proof", [""], [1], ["a\0b"]]) assert.throws(() => skillFlags("--skill", bad));
  assert.deepEqual(skillFlags("--skill", undefined), []);
});

test("a dependent burst and its preview use --after instead of the orchestrator's checkout", () => {
  assert.deepEqual(burstArgs("e", { task: "write tests", after: "Review API" }),
    ["-e", "e", "burst", "--after=Review API", "--approved", "--", "write tests"]);
  assert.deepEqual(burstCheckArgs("e", { after: "block:first" }),
    ["-e", "e", "burst", "--after=block:first", "--approved", "--check"]);
  assert.throws(() => burstArgs("e", { task: "tests", after: "first", repo: "/repo" }), /preceding burst/);
});

test("project config rejects remote hosts before any local effort lookup and keeps legacy local calls", () => {
  assert.deepEqual(projectConfigArgs("same-name"),["-e","same-name","project-config","--json"]);
  assert.throws(() => projectConfigArgs("same-name","remote"),/remote hosts/);
  assert.throws(() => projectConfigArgs("same-name",null,{name:"changed"}),/remote hosts/);
  assert.deepEqual(projectConfigArgs("same-name","local",{name:"-flag"}),["-e","same-name","project-config","--json",'--update={"name":"-flag"}']);
});
