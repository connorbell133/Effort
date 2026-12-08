import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { problems, resolveProfile } from "./burst.ts";
import { discoverable, omit, recorded, relaunchSkills, requireAvailable, selectSkills, SkillsUnavailable } from "./skills.ts";
import { selection } from "./switch.ts";
import type { Bag } from "./core.ts";

const env = {}; // no CODEX_HOME, XDG_CONFIG_HOME or OpenCode switches from the machine running the tests
function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rex-effort-skills-"))),
    home = join(root, "home"),
    checkout = join(root, "work");
  mkdirSync(checkout, { recursive: true });
  const skill = (dir: string, name: string, text = name) => {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${text}\n---\n`);
    return join(dir, name);
  };
  const conf: Bag = {
    _home: join(home, ".rex-effort"),
    skill_paths: ["~/.claude/skills"],
    finish: { report: "" },
    agents: {
      claude: { cmd: "claude", kind: "claude", skills: "--plugin-dir {skills}" },
      codex: { cmd: "codex", kind: "codex" },
      opencode: { cmd: "opencode", kind: "opencode" },
      raw: { cmd: "something" },
    },
    profiles: { work: { agent: "claude", skills: ["proof"] } },
  };
  return { root, home, checkout, skill, conf, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("a bare name prefers the checkout's and the user's .agents/skills to rex-effort's own folders", () => {
  const w = world();
  try {
    const rex = w.skill(join(w.home, ".rex-effort/skills"), "proof"),
      claude = w.skill(join(w.home, ".claude/skills"), "proof");
    const pick = () => selectSkills(w.conf, { agent: "claude", skills: ["proof"] }, w.checkout, "claude", env, w.home)[0]!;
    assert.equal(pick().path, rex);
    assert.deepEqual(pick().others, [claude]);
    const user = w.skill(join(w.home, ".agents/skills"), "proof");
    assert.equal(pick().path, user);
    assert.equal(pick().scope, "user");
    const repo = w.skill(join(w.checkout, ".agents/skills"), "proof");
    assert.equal(pick().path, repo);
    assert.equal(pick().scope, "repo");
    assert.deepEqual(pick().others, [user, rex, claude]);
  } finally {
    w.done();
  }
});

test("Claude-only skill: Codex is refused, and accepted once the same folder is linked where Codex looks", () => {
  const w = world();
  try {
    const path = w.skill(join(w.home, ".claude/skills"), "proof");
    // Launched on Claude: handed over as a plugin.
    const launched = selectSkills(w.conf, { agent: "claude", skills: ["proof"] }, w.checkout, "claude", env, w.home);
    assert.deepEqual(launched.map((s) => [s.name, s.delivery, s.available]), [["proof", "plugin", true]]);
    const record = recorded(launched);
    // Switching to Codex: Codex does not read ~/.claude/skills.
    const codex = relaunchSkills(w.conf, record, { agent: "codex" }, w.checkout, "claude", env, w.home);
    assert.equal(codex[0]!.available, false);
    assert.throws(() => requireAvailable(codex), (e: unknown) => {
      assert.ok(e instanceof SkillsUnavailable);
      assert.match(e.message, /skill 'proof' .* is not available to codex \(harness codex\)/);
      assert.match(e.message, /ln -s ~\/\.claude\/skills\/proof ~\/\.agents\/skills\/proof/);
      assert.match(e.message, /--without-skill proof/);
      return true;
    });
    // A raw command has no kind: rex-effort cannot vouch for it.
    assert.match(relaunchSkills(w.conf, record, { agent: "raw" }, w.checkout, "claude", env, w.home)[0]!.reason, /has no kind/);
    // A distinct skill with the same name is not this one.
    w.skill(join(w.home, ".agents/skills"), "proof", "another");
    assert.match(relaunchSkills(w.conf, record, { agent: "codex" }, w.checkout, "claude", env, w.home)[0]!.reason, /different 'proof'/);
    rmSync(join(w.home, ".agents/skills/proof"), { recursive: true });
    // The user links the same folder under another name: same identity, so Codex has it.
    symlinkSync(path, join(w.home, ".agents/skills/my-proof"));
    const after = requireAvailable(relaunchSkills(w.conf, record, { agent: "codex" }, w.checkout, "claude", env, w.home));
    assert.deepEqual(after.map((s) => [s.name, s.path, s.delivery, s.seen]), [["proof", path, "native", join(w.home, ".agents/skills/my-proof")]]);
  } finally {
    w.done();
  }
});

test("OpenCode loads one skill per name: a nearer folder with the name shadows the selected one", () => {
  const w = world();
  try {
    const path = w.skill(join(w.home, ".agents/skills"), "proof");
    const pick = () => selectSkills(w.conf, { agent: "opencode", skills: ["proof"] }, w.checkout, "claude", env, w.home)[0]!;
    assert.equal(pick().seen, join(w.home, ".agents/skills/proof"));
    w.skill(join(w.checkout, ".opencode/skills"), "proof", "local");
    assert.equal(pick().path, path); // still the first candidate, never swapped for the one OpenCode sees
    assert.equal(pick().available, false);
    assert.match(pick().reason, /opencode loads a different 'proof'/);
  } finally {
    w.done();
  }
});

test("links to one folder are one skill; two folders with one name in one run are refused", () => {
  const w = world();
  const a = w.skill(join(w.home, "lib"), "proof"),
    b = w.skill(join(w.home, "other"), "proof");
  try {
    mkdirSync(join(w.home, ".agents/skills"), { recursive: true });
    symlinkSync(a, join(w.home, ".agents/skills/proof"));
    const list = selectSkills(w.conf, { agent: "claude", skills: ["proof", "~/lib/proof"] }, w.checkout, "claude", env, w.home);
    assert.deepEqual(list.map((s) => s.path), [a]);
    assert.throws(() => selectSkills(w.conf, { agent: "claude", skills: ["proof", b] }, w.checkout, "claude", env, w.home), /two different skills are named 'proof'/);
  } finally {
    w.done();
  }
});

test("a run-only omission changes neither the profile nor the record, and works for a skill that is gone", () => {
  const w = world();
  try {
    const saved = structuredClone(w.conf.profiles);
    const p = resolveProfile(w.conf, "work", ["extra"], {}, ["proof"]);
    assert.deepEqual(p.skills, ["extra"]);
    assert.deepEqual(w.conf.profiles, saved);
    assert.throws(() => resolveProfile(w.conf, "work", [], {}, ["nope"]), /--without-skill nope: no skill named nope/);
    const gone = [{ name: "proof", spec: "proof", path: join(w.root, "deleted/proof"), source: w.root, scope: "user" }];
    assert.throws(() => relaunchSkills(w.conf, gone, { agent: "codex" }, w.checkout, "claude", env, w.home), /is gone from .*--without-skill proof/);
    assert.deepEqual(relaunchSkills(w.conf, omit(gone, ["proof"]), { agent: "codex" }, w.checkout, "claude", env, w.home), []);
  } finally {
    w.done();
  }
});

test("a switch keeps the launched skills and model source; an old block without a record never guesses", () => {
  const w = world();
  const prev = process.env.HOME;
  process.env.HOME = w.home;
  try {
    const launched = w.skill(join(w.home, ".claude/skills"), "proof");
    w.skill(join(w.home, ".claude/skills"), "later");
    const conf = { ...w.conf, profiles: { work: { agent: "claude", model: "opus", skills: ["later"] } } };
    const block = (spawn: Bag) => ({ name: "b", cwd: w.checkout, spawn: { dir: w.checkout, profile: "work", ...spawn } });
    const rec = [{ name: "proof", spec: "proof", path: launched, source: join(w.home, ".claude/skills"), scope: "config" }];
    const kept = selection({}, conf, block({ skills: rec }), "claude");
    assert.equal(kept.from, "launch");
    assert.deepEqual(kept.skills.map((s) => s.path), [launched]); // the profile now says "later": not used
    assert.deepEqual([kept.model, kept.model_source], ["opus", "profile"]);
    const picked = selection({}, conf, block({ skills: rec }), "claude", "sonnet");
    assert.deepEqual([picked.model, picked.model_source], ["sonnet", "override"]);
    assert.deepEqual(selection({}, conf, block({ skills: rec }), "codex").skills.map((s) => s.available), [false]);
    assert.ok(selection({}, conf, block({ skills: rec }), "codex").discoverable.every((s) => s.delivery === "native"));
    // No record: the profile's current skills, said so; with two folders named alike it refuses to pick.
    const legacy = selection({}, conf, block({}), "claude");
    assert.equal(legacy.from, "profile");
    assert.deepEqual(legacy.skills.map((s) => s.name), ["later"]);
    w.skill(join(w.home, ".agents/skills"), "later", "another");
    assert.throws(() => selection({}, conf, block({}), "claude"), /no record of which 'later'/);
    assert.equal(selection({}, conf, block({}), "claude", undefined, undefined, ["later"]).skills.length, 0);
  } finally {
    process.env.HOME = prev;
    w.done();
  }
});

test("discoverable lists what the harness would find itself, not shadowed or already selected", () => {
  const w = world();
  try {
    const mine = w.skill(join(w.home, ".agents/skills"), "proof");
    w.skill(join(w.home, ".codex/skills"), "legacy");
    w.skill(join(w.home, ".claude/skills"), "claude-only");
    w.skill(join(w.checkout, ".agents/skills"), "repo");
    const selected = selectSkills(w.conf, { agent: "codex", skills: ["proof"] }, w.checkout, "claude", env, w.home);
    const codex = discoverable(w.conf, "codex", w.checkout, selected, env, w.home);
    assert.deepEqual(codex.map((s) => [s.name, s.scope]).sort(), [["legacy", "user"], ["repo", "repo"]]);
    assert.ok(!codex.some((s) => s.path === mine));
    const claude = discoverable(w.conf, "claude", w.checkout, [], env, w.home);
    assert.deepEqual(claude.map((s) => s.name).sort(), ["claude-only", "proof", "repo"]);
    assert.ok(claude.every((s) => s.delivery === "plugin"));
  } finally {
    w.done();
  }
});

test("app-wide profile settings are judged without a checkout, wherever the CLI runs", () => {
  const w = world();
  const prev = { home: process.env.HOME, cwd: process.cwd() };
  try {
    process.env.HOME = w.home;
    w.skill(join(w.home, ".claude/skills"), "proof"); // Claude-only
    w.skill(join(w.checkout, ".agents/skills"), "proof", "this repo's own"); // what the CLI's folder happens to have
    const conf = { ...w.conf, profiles: { cx: { agent: "codex", skills: ["proof"] }, cl: { agent: "claude", skills: ["proof", "./local"] } } };
    process.chdir(w.checkout);
    const out = problems(conf);
    assert.match(out["profiles.cx.skills"], /skill 'proof' \(~\/\.claude\/skills\/proof.*not available to codex/);
    assert.equal(out["profiles.cl.skills"], undefined); // a ./path is the checkout's: checked at burst time
    // A burst in that checkout does use the repo's skill.
    assert.equal(selectSkills(conf, conf.profiles.cx, w.checkout, "claude", env, w.home)[0]!.scope, "repo");
    assert.throws(() => selectSkills(conf, { agent: "codex", skills: ["nowhere"] }, null, "claude", env, w.home), /a burst also looks in its checkout's \.agents\/skills/);
  } finally {
    process.chdir(prev.cwd);
    process.env.HOME = prev.home;
    w.done();
  }
});
