/**
 * Archive's preview and result lines, split into what it does and what it leaves on disk. The engine words a kept
 * item `would keep …` in the preview and `kept …` in the result: a worktree, a local or remote branch, the effort config.
 */
export interface ArchiveLines {
  steps: string[];
  kept: string[];
}

const KEPT = /^(?:would keep|kept) /;

export function archiveLines(lines: string[]): ArchiveLines {
  return {
    steps: lines.filter((l) => !KEPT.test(l)),
    kept: lines.filter((l) => KEPT.test(l)).map((l) => l.replace(KEPT, "")),
  };
}

// The engine words a done step as an order (`close x`, `kill the Rex session x`); the success message says it happened.
const PAST: Record<string, string> = { close: "Closed", write: "Wrote", kill: "Killed", file: "Filed", mark: "Marked", put: "Put" };
const sentence = (l: string) => {
  const [verb = "", ...rest] = l.split(" ");
  const past = PAST[verb];
  return past ? [past, ...rest].join(" ") : l.charAt(0).toUpperCase() + l.slice(1);
};

/** The archive success message, one item per line: what it did, then each thing it kept. */
export function archiveSummary(lines: string[]): string[] {
  const { steps, kept } = archiveLines(lines);
  return [...steps.map(sentence), ...kept.map((k) => "Kept " + k)];
}
