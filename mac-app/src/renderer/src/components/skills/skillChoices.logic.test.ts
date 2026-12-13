import assert from "node:assert/strict";
import { test } from "node:test";

import type { SkillCheck, SkillStatus } from "../../../../../../engine/node/src/shared/effort";
import { offers, runLabel, skillLine, skillPlan } from "./skillChoices.logic.ts";

const proof: SkillStatus = {
  name: "proof", spec: "proof", path: "/h/.claude/skills/proof", source: "/h/.claude/skills", scope: "config",
  delivery: null, seen: null, available: false, others: [],
  reason: "skill 'proof' (~/.claude/skills/proof) is not available to codex (harness codex): … ln -s … or omit it for this run (--without-skill proof)",
};
const check = (skills: SkillStatus[]): SkillCheck => ({
  agent: "codex", kind: "codex", model: "gpt-5", model_source: "override", skills, unavailable: skills.filter((s) => !s.available).map((s) => s.name),
  discoverable: [{ name: "proof", path: "/h/.agents/skills/proof", source: "/h/.agents/skills", scope: "user", delivery: "native" },
    { name: "rex", path: "/h/.agents/skills/rex", source: "/h/.agents/skills", scope: "user", delivery: "native" }],
});

test("a Claude-only skill blocks a Codex switch until it is left out for this run or made available", () => {
  const blocked = skillPlan(check([proof]), []);
  assert.equal(blocked.ready, false);
  assert.deepEqual(blocked.blocked.map((s) => s.name), ["proof"]);
  assert.equal(runLabel("Switch agent", blocked), "Switch agent (1 unavailable skill)");
  assert.equal(skillLine(proof, "codex", "/h"), "skill_paths · ~/.claude/skills · not available to codex");

  const omitted = skillPlan(check([proof]), ["proof"]);
  assert.deepEqual([omitted.ready, omitted.without], [true, ["proof"]]);
  assert.equal(runLabel("Switch agent", omitted), "Switch agent without proof");

  // The user linked the same folder into ~/.agents/skills: the next check finds it natively.
  const linked = { ...proof, available: true, delivery: "native" as const, seen: "/h/.agents/skills/proof", reason: "" };
  const ok = skillPlan(check([linked]), []);
  assert.deepEqual([ok.ready, ok.without], [true, []]);
  assert.equal(runLabel("Switch agent", ok), "Switch agent");
  assert.equal(skillLine(linked, "codex", "/h"), "skill_paths · ~/.claude/skills · codex finds it at ~/.agents/skills/proof");
  assert.deepEqual(skillPlan(null, ["x"]), { blocked: [], without: [], ready: true });
});

test("the picker offers what the harness finds itself, keeping same-named skills apart", () => {
  const list = offers(check([{ ...proof, available: true, delivery: "plugin" }]), []);
  assert.deepEqual(list.map((o) => o.label), ["proof (/h/.agents/skills/proof)", "rex"]);
  assert.deepEqual(offers(check([]), ["/h/.agents/skills/rex"]).map((o) => o.label), ["proof"]);
});
