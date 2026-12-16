import { run, type Bag } from "./core.ts";

/**
 * What a checkout held when a burst started in it: its commit and the paths already changed. A burst can share a
 * checkout with the person and other blocks, so this is how Effort tells the burst's own changes from theirs.
 */
export interface CheckoutStart {
  head: string | null; // null: an unborn branch
  dirty: string[];
}

/** One `git status` entry: its two-letter code and path (the new path of a rename). */
export interface StatusEntry {
  code: string;
  path: string;
}

/** `git status --porcelain -z` output as entries. A rename or copy is followed by its source path, which is skipped. */
export function statusEntries(out: string): StatusEntry[] {
  const parts = out.split("\0"),
    entries: StatusEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i]!;
    if (item.length < 4) continue;
    entries.push({ code: item.slice(0, 2), path: item.slice(3) });
    if (/^[RC]/.test(item)) i++;
  }
  return entries;
}

/** Every changed path, each untracked file by itself (a new file in a folder that was already untracked is a change too). */
export function checkoutChanges(dir: string): StatusEntry[] | null {
  try {
    return statusEntries(run("git", "--no-optional-locks", "-C", dir, "status", "--porcelain", "-z", "--untracked-files=all"));
  } catch {
    return null; // not a Git checkout
  }
}

export function checkoutHead(dir: string): string | null {
  try {
    return run("git", "--no-optional-locks", "-C", dir, "rev-parse", "--verify", "--quiet", "HEAD").trim() || null;
  } catch {
    return null;
  }
}

export function checkoutStart(dir: string): CheckoutStart | null {
  const changes = checkoutChanges(dir);
  return changes && { head: checkoutHead(dir), dirty: changes.map(entry => entry.path) };
}

/** What the burst found already changed when it started. A burst recorded before starts were kept owns all it sees. */
function startedDirty(sp: Bag): Set<string> {
  const start = sp.start?.dirty ?? sp.readonly?.dirty;
  return new Set(Array.isArray(start) ? start : []);
}

/** The changes in a burst's checkout that were not there when it started. */
export function ownChanges(sp: Bag, changes: StatusEntry[]): StatusEntry[] {
  const before = startedDirty(sp);
  return changes.filter(entry => !before.has(entry.path));
}

/**
 * Whether a burst left nothing a PR could hold: its checkout is at the commit it started from and has no change the
 * burst made. Unknown (no recorded start, or the checkout can't be read) counts as changed.
 */
export function changedNothing(sp: Bag): boolean {
  if (!sp?.dir || !sp.start || !Object.hasOwn(sp.start, "head")) return false;
  const changes = checkoutChanges(sp.dir);
  if (!changes) return false;
  return checkoutHead(sp.dir) === sp.start.head && !ownChanges(sp, changes).length;
}
