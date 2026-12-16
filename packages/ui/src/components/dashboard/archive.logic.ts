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

/**
 * One upkeep line as the app shows it. The engine's lines are its CLI transcript: a planned step is `would close x`, a
 * done one an order (`close x`, `kill the Rex session x`). The app never shows them raw: a planned step reads as what
 * the action will do (`Close x`), a done one as what happened (`Closed x`). Any other line (a warning such as
 * `uncommitted in …`) keeps its words and starts with a capital.
 */
const PAST: Record<string, string> = { close: "Closed", write: "Wrote", kill: "Killed", file: "Filed", mark: "Marked", put: "Put", retire: "Retired", remove: "Removed", forget: "Forgot", free: "Freed", update: "Updated", archive: "Archived" };
export function upkeepSentence(line: string, done = false): string {
  const step = line.replace(/^would /, "");
  const [verb = "", ...rest] = step.split(" ");
  const past = done ? PAST[verb] : undefined;
  return past ? [past, ...rest].join(" ") : step.charAt(0).toUpperCase() + step.slice(1);
}

/** Archive's preview as the dialog lists it: what Archive will do, in the app's words, then what it leaves on disk. */
export function archivePreview(lines: string[]): ArchiveLines {
  const { steps, kept } = archiveLines(lines);
  return { steps: steps.map((l) => upkeepSentence(l)), kept };
}

/** The archive success message, one item per line: what it did, then each thing it kept. */
export function archiveSummary(lines: string[]): string[] {
  const { steps, kept } = archiveLines(lines);
  return [...steps.map((l) => upkeepSentence(l, true)), ...kept.map((k) => "Kept " + k)];
}
