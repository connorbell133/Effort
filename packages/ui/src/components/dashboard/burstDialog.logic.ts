// The Start a burst dialog's keyboard and draft rules, kept out of the component so they can be tested.

type Keys = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean };

/** ⌘Enter on a Mac, Ctrl+Enter elsewhere: start the burst. Plain Enter stays a newline in the task. */
export function isSubmitChord(e: Keys, mac: boolean): boolean {
  if (e.key !== "Enter" || e.isComposing || e.altKey || e.shiftKey) return false;
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/**
 * A task typed into the dialog, per effort, kept when the dialog is dismissed (Escape, the close button, a click
 * outside) so reopening it restores the task. Cancel and a started burst clear it.
 */
const drafts = new Map<string, string>();
export const burstDrafts = {
  get: (effort: string) => drafts.get(effort) ?? "",
  set: (effort: string, task: string) => (task.trim() ? drafts.set(effort, task) : drafts.delete(effort)),
  clear: (effort: string) => drafts.delete(effort),
};

export type PickerOption = { value: string; label: string };

/** The Checkout picker's choices: automatic, each known checkout, then a new worktree or another directory. */
export function checkoutOptions(known: { path: string }[]): PickerOption[] {
  return [
    { value: "automatic", label: "Automatic" },
    ...known.map((c) => ({ value: "path:" + c.path, label: c.path })),
    { value: "new", label: "New worktree from a repo" },
    { value: "directory", label: "Use another directory" },
  ];
}

/** The Run picker's value for "now". Not "" (Base UI shows an empty value as a placeholder) and not a name a queued burst could have. */
export const RUN_NOW = ":now";

/** The Run picker's choices: now, or after one of the blocks that has a checkout is accepted. */
export function runOptions(predecessors: { id: string; name: string }[]): PickerOption[] {
  return [{ value: RUN_NOW, label: "Now" }, ...predecessors.map((b) => ({ value: b.id, label: `After ${b.name} is accepted` }))];
}
