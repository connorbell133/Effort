import assert from "node:assert/strict";
import { test } from "node:test";
import type { HarnessKind, SettingRow } from "@effort/ui/bridge";
import { agentsFrom, takesProfileModel } from "../../../../engine/node/src/shared/harnessSettings.ts";
import { harnessTargets, switchRequest, switchBlock, switchTargets } from "./switchHarness.ts";

const bid = "block:00000000-0000-4000-8000-000000000004";
const block = { id: bid, harness: "codex", role: "orchestrator", cwd: "/tmp" } as const;
const model = { id: "opus[1m]", label: "Opus", description: "" };
const targets = [{ agent: "claude-min", kind: "claude", models: [model], efforts: [] }] as const;

test("a switch requires a live agent in this effort and a listed model of a ready replacement", async () => {
  const name = "Mac-app";
  const board = async () => ({ name, blocks: [block] });
  assert.equal(await switchBlock(name, bid, board), block);
  let lookups = 0;
  const count = () => { lookups++; return board(); };
  for (const id of ["Orchestrator", "--agent", "../block", "block:", 12]) await assert.rejects(switchBlock(name, id, count));
  for (const effort of ["../config", "-e", "", "a\nb", null]) await assert.rejects(switchBlock(effort, bid, count));
  assert.equal(lookups, 0);
  await assert.rejects(switchBlock(name, bid, async () => ({ name, blocks: [] })));
  await assert.rejects(switchBlock(name, bid, async () => ({ name: "Other", blocks: [block] })));
  await assert.rejects(switchBlock(name, bid, async () => ({ name, blocks: [{ ...block, role: "shell" }] })));
  assert.deepEqual(switchRequest("Mac-app", bid, "claude-min", model.id, targets), { effort: name, target: bid, agent: "claude-min", model: model.id, without: undefined, exact: true });
  for (const agent of ["codex", "absent", "--agent", {}, null]) assert.throws(() => switchRequest("Mac-app", bid, agent, model.id, targets));
  assert.deepEqual(switchRequest("Mac-app", bid, "claude-min", model.id, targets, ["proof"]), { effort: name, target: bid, agent: "claude-min", model: model.id, without: ["proof"], exact: true });
  for (const id of ["missing", "--help", "opus\n", 1]) assert.throws(() => switchRequest("Mac-app", bid, "claude-min", id, targets));
});

test("the picker offers one ready, model-capable target per other kind", async () => {
  const rows: SettingRow[] = [];
  for (const [name, kind, cmd] of [["codex", "codex", "running"], ["claude", "claude", "missing"], ["claude-min", "claude", "installed --flag"], ["second", "claude", "installed"], ["other", "opencode", "unsupported"]]) {
    for (const [k, value] of Object.entries({kind, cmd, model: "--model {model}"})) rows.push({ key: `burst.agents.${name}.${k}`, value, area: "", source: "effort", problem: "" });
  }
  const seen: HarnessKind[] = [];
  const catalog = async (kind: HarnessKind) => {
    seen.push(kind);
    return { models: kind === "opencode" ? [] : [{ ...model, id: "opus" }], efforts: ["high"] };
  };
  const choices = await switchTargets(block, rows, async cmds => {
    assert.deepEqual(cmds.sort(), ["installed", "missing"]);
    return { installed: {path: "/bin/installed", version: "1.0"}, missing: {path: "/bin/missing", version: null} };
  }, catalog);
  assert.deepEqual(seen, ["claude", "opencode"]);
  assert.deepEqual(choices.map(t => [t.agent, t.kind]), [["claude-min", "claude"]]);
  assert(choices[0]!.models.some(m => m.id === "opus"));
  assert(choices[0]!.efforts.includes("high"));
  // a new effort's orchestrator: every ready kind, the block's own included (no block yet)
  const all = await harnessTargets(rows, async () => ({ installed: {path: "/bin/installed", version: "1.0"}, running: {path: "/bin/running", version: "2"} }), catalog, null);
  assert.deepEqual(all.filter(t => t.kind === "claude").map(t => t.agent), ["claude-min"]);
});

test("profile aliases take a model through a flag or a resumed thread", () => {
  const rows = Object.entries({
    "review.kind": "codex", "review.model": "", "review.resume": "codex resume {thread}", "review.thread.sandbox": "read-only",
    "lean.kind": "claude", "lean.model": "--model {model}", "fixed.model": "--model opus", "shell.cmd": "sh",
  }).map(([field, value]) => ({ key: `burst.agents.${field}`, value, area: "", source: "global" as const, problem: "" }));
  assert.deepEqual(agentsFrom(rows).filter(takesProfileModel).map(a => a.name), ["review", "lean"]);
  assert.equal(takesProfileModel(undefined), false);
});
