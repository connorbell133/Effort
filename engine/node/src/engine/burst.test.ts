import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  splitArgs,
  command,
  merge,
  fill,
  resolveProfile,
  modelOf,
  loadBurst,
  starter,
  kind,
  ignored,
  problems,
  burstChecks,
  nextName,
  promptInfo,
  promptFile,
  writePrompt,
  editHooks,
  hookTrust,
  inlineToml,
  resumeCommand,
} from "./burst.ts";

function scratch(fn: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "rex-effort-burst-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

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

test("burst settings layer the starter, the global file and the effort key by key, and the global file starts empty", () =>
  scratch((dir) => {
    const path = join(dir, "burst.json");
    const conf = loadBurst({ burst: { default: "ui", profiles: { backend: { model: "m2" }, mine: { agent: "claude" } } } }, path);
    assert.equal(readFileSync(path, "utf8"), "{}\n", "no copy of the starter to go stale");
    assert.equal(conf.default, "ui");
    assert.equal(conf.profiles.backend.model, "m2");
    assert.equal(conf.profiles.backend.until, "green", "the rest of the profile stays");
    assert.ok(conf.profiles.mine);
    assert.equal(starter.profiles.backend.model, "sonnet", "the starter is not mutated");
    writeFileSync(path, JSON.stringify({ agents: { claude: { cmd: "claude" } }, texts: { switch_orchestrator: "My switch" } }));
    const old = loadBurst({ burst: { texts: { new_orchestrator: "My new" } } }, path);
    assert.equal(old.agents.claude.cmd, "claude", "the file wins where it says something");
    assert.equal(old.agents.claude.prompt, "-- {prompt}", "new built-in keys still arrive");
    assert.deepEqual([old.texts.switch_orchestrator, old.texts.new_orchestrator], ["My switch", "My new"]);
    assert.equal(old.texts.orchestrator, starter.texts.orchestrator);
  }));

test("profiles resolve with flags, harness kinds, models a harness cannot run, ignored flags and the problems they raise", () =>
  scratch((dir) => {
    const conf = loadBurst({}, join(dir, "burst.json"));
    const p = resolveProfile(conf, undefined, [], { until: "pr", shared: false });
    assert.deepEqual([p.profile, p.model, p.until, p.place], ["backend", "sonnet", "pr", "worktree"]);
    assert.equal(resolveProfile(conf, "researcher").place, "dir");
    assert.equal(resolveProfile(conf, "researcher", [], { shared: false }).shared, true, "an absent --shared keeps the profile's");
    assert.throws(() => resolveProfile(conf, "nope"), /no profile 'nope'/);
    assert.throws(() => resolveProfile(conf, "ui", [], { until: "nope" }), /no finish mode 'nope'/);

    assert.equal(kind(conf, resolveProfile(conf, "ui", [], { agent: "opencode" })), "opencode");
    assert.equal(kind(conf, resolveProfile(conf, "ui", [], { agent: "aider --yes" })), null, "a raw command");
    assert.deepEqual(command(conf, resolveProfile(conf, "ui", [], { agent: "opencode", model: "m" }), "go"), ["opencode", "--auto", "--prompt", "go"]);
    assert.deepEqual(command(conf, resolveProfile(conf, "ui", [], { agent: "codex", model: "gpt-x" }), "go"),
      ["codex", "--dangerously-bypass-approvals-and-sandbox", "--model", "gpt-x", "-c", "model_reasoning_effort=high",
        "-c", "hooks=" + inlineToml(editHooks(conf.agents.codex)), "--", "go"]);

    const codex = resolveProfile(conf, "backend", [], { agent: "codex" });
    assert.equal(modelOf(conf, codex)[0], null, "Claude's model is not passed to Codex");
    assert.match(modelOf(conf, codex)[1], /sonnet/);
    assert.ok(!command(conf, codex).includes("--model"));
    assert.deepEqual(modelOf(conf, resolveProfile(conf, "backend", [], { agent: "codex", model: "gpt-test" })), ["gpt-test", ""]);

    const lean = command(conf, resolveProfile(conf, "backend", [], { agent: "claude-lean", tools: "Bash,Read" }));
    assert.deepEqual(lean.slice(-2), ["--tools", "Bash,Read"]);
    const off = merge(conf, { agents: { claude: { chrome: "--chrome", effort: "" } } });
    const argv = command(off, { ...resolveProfile(off, "ui"), chrome: true });
    assert.ok(argv.includes("--chrome") && !argv.includes("--effort"), "an empty fragment switches a built-in flag off");
    assert.ok(!command(off, resolveProfile(off, "ui")).includes("--chrome"), "the profile does not set it");

    const custom = merge(conf, {
      agents: { mine: { cmd: "mine", kind: "gemini" } },
      profiles: { oc: { agent: "opencode", model: "anthropic/x", effort: "high" }, cx: { agent: "codex", model: "claude-opus-4-1" } },
    });
    assert.equal(kind(custom, resolveProfile(custom, "ui", [], { agent: "mine" })), null);
    assert.deepEqual(ignored(custom, resolveProfile(custom, "oc")), ["model", "effort"]);
    assert.deepEqual(ignored(custom, resolveProfile(custom, "ui")), []);
    const bad = problems(custom);
    for (const key of ["agents.mine.kind", "profiles.oc.model", "profiles.oc.effort", "profiles.cx.model"]) assert.ok(bad[key], key);
    assert.ok(!bad["profiles.ui.model"]);
  }));

test("finish checks follow the profile's until and proof, and burst names skip taken ones", () =>
  scratch((dir) => {
    const conf = loadBurst({}, join(dir, "burst.json"));
    assert.deepEqual(burstChecks(conf, resolveProfile(conf, "ui")), ["pr", "green", "report"]);
    assert.deepEqual(burstChecks(conf, resolveProfile(conf, "researcher")), ["report"]);
    conf.profiles.ui.proof = true;
    assert.deepEqual(burstChecks(conf, resolveProfile(conf, "ui")), ["pr", "green", "report", "proof"]);
    assert.deepEqual(burstChecks(conf, resolveProfile(conf, "ui", [], { until: "standing" })), ["proof"]);
    assert.match(problems(conf)["profiles.ui.proof"], /no skill says how/);
    const st = {};
    assert.deepEqual([nextName(st), nextName(st, ["BURST-3"]), nextName(st, ["BURST-3"])], ["BURST-1", "BURST-2", "BURST-4"]);
  }));

test("a prompt edit shadows the starter's and a reset brings it back; paths that are no profile's prompt are refused", () =>
  scratch((dir) => {
    const mine = join(dir, "mine.md"),
      secret = join(dir, "secret");
    writeFileSync(mine, "my prompt");
    writeFileSync(secret, "key");
    const conf = loadBurst({ burst: { profiles: { x: { prompt: mine } } } }, join(dir, "burst.json"));
    let info = promptInfo(conf, "ui.md");
    assert.deepEqual([info.source, info.builtin], ["built-in", true]);
    writePrompt(conf, "ui.md", "mine");
    info = promptInfo(conf, "ui.md");
    assert.deepEqual([info.source, info.text, info.path], ["global", "mine", join(dir, "prompts", "ui.md")]);
    writePrompt(conf, "ui.md", null);
    assert.equal(promptInfo(conf, "ui.md").source, "built-in");
    const fresh = promptInfo(conf, "new.md");
    assert.deepEqual([fresh.text, fresh.source, fresh.builtin], ["", "global", false]);
    writePrompt(conf, "new.md", "hello\n\n");
    assert.equal(promptFile(conf, "new.md"), "hello");
    assert.throws(() => writePrompt(conf, "new.md", null), /no built-in/, "never delete the only copy");
    assert.equal(promptInfo(conf, mine).text, "my prompt", "the path a profile names");
    writePrompt(conf, mine, "edited");
    assert.equal(promptFile(conf, mine), "edited");
    for (const bad of [secret, "../secret", "./x.md", "~/x.md", "~root", "-x", "sub/x.md", ""]) {
      assert.throws(() => promptInfo(conf, bad), /refused/, bad);
      assert.throws(() => writePrompt(conf, bad, "pwned"), /refused/, bad);
    }
    assert.equal(readFileSync(secret, "utf8"), "key");
  }));

test("a Codex block started on its command gets rex-effort's edit hooks as one TOML override, never on resume", () => {
  const cfg = { ...starter, _home: "/unused" };
  const p = resolveProfile(cfg, "", []);
  p.agent = "codex";
  const hooks = editHooks(starter.agents.codex)!;
  assert.deepEqual(Object.keys(hooks), ["PreToolUse", "PostToolUse", "state"]);
  for (const event of ["PreToolUse", "PostToolUse"]) {
    assert.equal(hooks[event][0].matcher, "^apply_patch$");
    const run: string = hooks[event][0].hooks[0].command;
    assert.match(run, /bin\/rex-effort-engine'? touched/);
    assert.doesNotMatch(run, /\{cli\}/);
    assert.equal(run.endsWith("touched --check"), event === "PreToolUse");
  }
  const flag = ["-c", "hooks=" + inlineToml(hooks)];
  const argv = command(cfg, p, "go");
  assert.deepEqual(argv.slice(-4), [...flag, "--", "go"], "the hooks come before the prompt");
  assert.doesNotMatch(argv.join(" "), /bypass-hook-trust/, "no other hook runs unreviewed");
  assert.deepEqual(Object.keys(hooks.state), ["/<session-flags>/config.toml:pre_tool_use:0:0", "/<session-flags>/config.toml:post_tool_use:0:0"]);
  assert.deepEqual(resumeCommand(cfg, p, "T1"), ["codex", "resume", "T1"], "a -c would take the TUI out of the daemon");
  assert.equal(editHooks(starter.agents.claude), null, "Claude's hooks come with its plugin");
  assert.equal(editHooks({ ...starter.agents.codex, hooks: "" }), null, "a user can turn them off");
  assert.equal(inlineToml({ a: [{ "b c": "x\"y", n: 10, t: true }] }), '{ a = [{ "b c" = "x\\"y", n = 10, t = true }] }');
});

test("hookTrust gives Codex the key and hash it records for a reviewed hook, so ours run with no review prompt", () => {
  // The hashes Codex 0.175's `hooks/list` reported for these hooks given as session flags.
  const group = { matcher: "^apply_patch$", hooks: [{ type: "command", command: "/tmp/hook.sh", timeout: 10 }] };
  assert.deepEqual(hookTrust({ PreToolUse: [group], PostToolUse: [group] }), {
    "/<session-flags>/config.toml:pre_tool_use:0:0": { trusted_hash: "sha256:6ce6ecba0c9922440b6a7686d450789d6b09ebbd15dae1cb39e7943727dc645a" },
    "/<session-flags>/config.toml:post_tool_use:0:0": { trusted_hash: "sha256:7baaa4ca9c118becb4bc92cf12a9fd651768391602a78783e34959d032ef9dc3" },
  });
});

test("an empty profile model is the harness default: it hides an inherited model and never reaches the command (EFT-293)", () =>
  scratch((dir) => {
    const conf = merge(loadBurst({}, join(dir, "burst.json")), { profiles: { ui: { agent: "codex", model: "" } } });
    const ui = resolveProfile(conf, "ui");
    assert.equal(modelOf(conf, ui)[0], null, "the starter's opus is not inherited");
    assert.ok(!command(conf, ui, "go").includes("--model"), "no --model, and never --model \"\"");
  }));

test("values saved before the content rules are reported on their settings rows (EFT-308)", () =>
  scratch((dir) => {
    const conf = merge(loadBurst({}, join(dir, "burst.json")), {
      profiles: { old: { agent: "claude", prompt: "../x.md", dir: "relative", skills: ["a", "a"] } },
      checkout_policy: { pinned: ["/x", "/x"] },
    });
    const bad = problems(conf);
    assert.match(bad["profiles.old.prompt"], /not a path/);
    assert.match(bad["profiles.old.dir"], /An absolute folder/);
    assert.match(bad["profiles.old.skills"], /Listed more than once: a/);
    assert.match(bad["checkout_policy.pinned"], /Listed more than once: \/x/);
  }));
