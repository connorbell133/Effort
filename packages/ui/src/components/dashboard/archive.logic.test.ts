import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveLines, archivePreview, archiveSummary, upkeepSentence } from "./archive.logic.ts";

const preview = [
  "would close builder (agent)",
  "would write the final handoff",
  "would kill the Rex session qa-throwaway",
  "would keep worktree Orchestrator (/w/qa-throwaway)",
  "would keep worktree qa-n (/w/qa-n)",
  "would keep local branch qa-throwaway",
  "would keep local branch qa-n",
  "would keep remote branch origin/qa-n",
  "would keep the effort config /h/.rex-effort/efforts/qa-throwaway.json",
];

test("archiveLines lists what archive keeps apart from what it does", () => {
  const { steps, kept } = archiveLines(preview);
  assert.deepEqual(steps, preview.slice(0, 3));
  assert.deepEqual(kept, [
    "worktree Orchestrator (/w/qa-throwaway)",
    "worktree qa-n (/w/qa-n)",
    "local branch qa-throwaway",
    "local branch qa-n",
    "remote branch origin/qa-n",
    "the effort config /h/.rex-effort/efforts/qa-throwaway.json",
  ]);
});

test("archiveSummary puts each item of the result on its own line, kept items last", () => {
  const result = ["close builder (agent)", "write the final handoff", "kill the Rex session qa-throwaway", "kept worktree qa-n (/w/qa-n)", "kept remote branch origin/qa-n"];
  assert.deepEqual(archiveSummary(result), [
    "Closed builder (agent)",
    "Wrote the final handoff",
    "Killed the Rex session qa-throwaway",
    "Kept worktree qa-n (/w/qa-n)",
    "Kept remote branch origin/qa-n",
  ]);
});

test("the Archive dialog lists every step the engine plans in the app's words, never as CLI dry-run output (EFT-348)", () => {
  // Every line form the engine's close preview writes (upkeep.ts closePreviewLines), plus what it keeps.
  const engine = [
    "Live changes unchecked in jj workspace desk (/w/desk).",
    "uncommitted in desk one (/w/desk): M src/a.ts",
    "would close Orchestrator (orchestrator)",
    "would close desk one (agent)",
    "would file 2 bursts whose block is already gone: a, b",
    "would put back the Git hooks of /w/desk (its checkout guard)",
    "would write the final handoff",
    "would kill the Rex session qa-s4-a",
    "would mark it archived (its Rex session is already gone)",
    "would keep worktree qa-n (/w/qa-n)",
    "would keep the effort config /h/.rex-effort/efforts/qa-s4-a.json",
  ];
  const { steps, kept } = archivePreview(engine);
  assert.deepEqual(steps, [
    "Live changes unchecked in jj workspace desk (/w/desk).",
    "Uncommitted in desk one (/w/desk): M src/a.ts",
    "Close Orchestrator (orchestrator)",
    "Close desk one (agent)",
    "File 2 bursts whose block is already gone: a, b",
    "Put back the Git hooks of /w/desk (its checkout guard)",
    "Write the final handoff",
    "Kill the Rex session qa-s4-a",
    "Mark it archived (its Rex session is already gone)",
  ]);
  assert.deepEqual(kept, ["worktree qa-n (/w/qa-n)", "the effort config /h/.rex-effort/efforts/qa-s4-a.json"]);
  for (const line of steps) assert.doesNotMatch(line, /^would |^[a-z]/);
});

test("a done step reads as what happened, a planned one as what will happen, from the same line", () => {
  assert.equal(upkeepSentence("would retire desk → done"), "Retire desk → done");
  assert.equal(upkeepSentence("retire desk → done", true), "Retired desk → done");
  assert.equal(upkeepSentence("would kill the Rex session x", true), "Killed the Rex session x");
  assert.equal(upkeepSentence("something new the plan does not know", true), "Something new the plan does not know");
});
