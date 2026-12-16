import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveLines, archivePreviewSteps, archiveSummary } from "./archive.logic.ts";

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

test("archive confirmation uses action labels and preserves uncommitted-file warnings", () => {
  assert.deepEqual(archivePreviewSteps([
    ...archiveLines(preview).steps,
    "uncommitted in builder (/w/b): M README.md",
    "would mark it archived (its Rex session is already gone)",
  ]), [
    { text: "Close builder (agent)", warning: false },
    { text: "Write the final handoff", warning: false },
    { text: "End Rex session qa-throwaway", warning: false },
    { text: "Uncommitted in builder (/w/b): M README.md", warning: true },
    { text: "Mark this effort as archived. Its Rex session has already ended.", warning: false },
  ]);
});
