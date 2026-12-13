import { NEW_EFFORT_NAME, type EffortHome, type EffortSummary } from "../../../../../../engine/node/src/shared/effort.ts";

/**
 * Where existing efforts work, most recent first: each orchestrator's folder, then its shells' and services'. Burst
 * worktrees are left out: they go when their PR merges.
 */
export function recentCheckouts(homes: EffortHome[], max = 8): string[] {
  const rows = homes.flatMap((h) =>
    h.blocks
      .filter((b) => b.cwd && (b.id === h.orchestrator || b.role === "shell" || b.role === "service"))
      .map((b) => ({ cwd: b.cwd.replace(/\/+$/, ""), orch: b.id === h.orchestrator, since: b.since ?? "" })),
  );
  rows.sort((a, b) => Number(b.orch) - Number(a.orch) || b.since.localeCompare(a.since));
  return [...new Set(rows.map((r) => r.cwd))].slice(0, max);
}

/** Why `name` can't be a new effort, before asking the CLI (which checks again); null when it can. */
export function newEffortProblem(name: string, efforts: EffortSummary[]): string | null {
  if (!name) return null; // nothing typed yet
  if (name !== name.trim() || !NEW_EFFORT_NAME.test(name)) return "Letters, digits, spaces, _ . - (no slash), 64 at most.";
  const config = name.replace(/[^A-Za-z0-9_.-]+/g, "-");
  if (efforts.some((e) => e.session === name || e.name === config || e.name === name)) return `${name} is taken.`;
  return null;
}
