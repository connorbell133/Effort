// Checkout policy: who may write where in a checkout several blocks share. A writer owns a file area (paths and
// globs relative to the checkout); a helper edits but does not commit. Recorded per checkout in the effort's state
// (`checkout_policy`) and enforced by a guard of Git hooks that only that checkout uses.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { commandTimeout } from "./commandDeadline.ts";

type Bag = Record<string, any>;
export type CheckoutRole = "writer" | "helper";
export interface Member {
  name: string;
  role: CheckoutRole;
  owns: string[]; // empty: the whole checkout
}
/** Block id → its part in one checkout. */
export type Policy = Record<string, Member>;

const GLOB = /[*?[]/;
const escape = (s: string) => s.replace(/[.+^${}()|\\]/g, "\\$&");

/** The regular expression body of a glob: `*` and `?` stay within a folder, `**` crosses folders. */
function globBody(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        out += "(?:.*/)?";
      } else out += ".*";
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end < 0) out += "\\[";
      else {
        out += "[" + glob.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]";
        i = end;
      }
    } else out += escape(c);
  }
  return out;
}

/** An area owns the paths it names and everything under them: `src/api`, `docs/`, `src/**\/*.ts`. */
export function areaPattern(area: string): RegExp {
  return new RegExp("^" + globBody(area) + "(?:/.*)?(?!.)", "s");
}

export function inArea(path: string, owns: string[]): boolean {
  if (!owns.length) return true;
  return owns.some((a) => areaPattern(a).test(path));
}

/** The part of an area before its first glob character, cut back to a whole folder. */
export function fixedPart(area: string): string {
  const m = GLOB.exec(area);
  if (!m) return area;
  const head = area.slice(0, m.index);
  return head.includes("/") ? head.slice(0, head.lastIndexOf("/")) : "";
}

const related = (a: string, b: string) => !a || !b || a === b || a.startsWith(b + "/") || b.startsWith(a + "/");

function literalMeetsGlob(path: string, glob: string): boolean {
  if (!related(path, fixedPart(glob))) return false;
  if (glob.includes("**")) return true; // could match anything under the shared folder
  const gs = glob.split("/"),
    ps = path.split("/");
  if (ps.length >= gs.length) return new RegExp("^" + globBody(glob) + "$").test(ps.slice(0, gs.length).join("/"));
  // A path under `path` could still match: compare the folders they have in common.
  return new RegExp("^" + globBody(gs.slice(0, ps.length).join("/")) + "$").test(path);
}

/**
 * Whether two areas can name the same file. An empty area is the whole checkout. Two globs under related folders
 * count as overlapping: split finely by folder, not by extension.
 */
export function overlaps(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return true;
  for (const x of a)
    for (const y of b) {
      const gx = GLOB.test(x),
        gy = GLOB.test(y);
      if (!gx && !gy ? related(x, y) : !gx ? literalMeetsGlob(x, y) : !gy ? literalMeetsGlob(y, x) : related(fixedPart(x), fixedPart(y)))
        return true;
    }
  return false;
}

/** `--owns` values as areas relative to the checkout: commas split, `./` and trailing `/` dropped. */
export function parseOwns(values: string[] | undefined, checkout: string): string[] {
  const out: string[] = [];
  for (const raw of (values ?? []).flatMap((v) => v.split(","))) {
    let v = raw.trim();
    if (!v) continue;
    if (isAbsolute(v)) {
      const rel = relative(checkout, v);
      if (rel.startsWith("..") || isAbsolute(rel)) throw Error(`--owns ${raw}: not inside ${checkout}`);
      v = rel;
    }
    v = v.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
    if (!v || v === ".") throw Error(`--owns ${raw}: the whole checkout is not an area; leave --owns out for that`);
    if (v.split("/").includes("..")) throw Error(`--owns ${raw}: an area stays inside the checkout`);
    if (/[{}]/.test(v)) throw Error(`--owns ${raw}: braces are not read (and a comma starts the next area); name each area`);
    try {
      areaPattern(v);
    } catch {
      throw Error(`--owns ${raw}: not a glob rex-effort can read`);
    }
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

export const describeArea = (owns: string[]) => (owns.length ? owns.join(", ") : "the whole checkout");

/** The writers in `policy` whose area overlaps `owns`, leaving out `except`. */
export function clashes(policy: Policy, owns: string[], except: string[] = []): Member[] {
  return Object.entries(policy)
    .filter(([id, m]) => m.role === "writer" && !except.includes(id) && overlaps(m.owns, owns))
    .map(([, m]) => m);
}

/** The member a block id is in a policy: by its own id or any Rex block it ran in before. */
export function memberOf(policy: Policy | undefined, ids: string[]): [string, Member] | null {
  if (!policy) return null;
  for (const id of ids) if (policy[id]) return [id, policy[id]];
  return null;
}

/** A block's part in a checkout when the policy does not name it: the orchestrator and unshared bursts write. */
export const defaultRole = (b: Bag, spawn?: Bag): CheckoutRole => {
  const sp = spawn ?? b.spawn;
  // A block that handed its checkout to the burst queued after it (burst --after) only helps there now.
  return b.role === "orchestrator" || !(sp?.shared || sp?.handed_to) ? "writer" : "helper";
};

/** `burst --after`: the blocks a queued burst takes a checkout over from become helpers there, in place. */
export function handOver(policy: Policy, ids: string[] = []): Policy {
  for (const id of ids) if (policy[id]) Object.assign(policy[id], { role: "helper", owns: [] });
  return policy;
}

// ---- What the guard decides. Pure: Git is asked through the functions passed in. ----

export interface Verdict {
  refuse?: string; // text: the Git command fails with it
  report?: string; // text: Git goes ahead; the orchestrator is told
  what?: string; // commit, outside, stash, reset, switch, moved, edit
}
export interface GuardContext {
  member: Member;
  others: string[]; // names of the other blocks in the checkout
  checkout: string;
  texts: Bag;
}
const fill = (text: string, values: Bag) =>
  Object.entries(values).reduce((s, [k, v]) => s.replaceAll("{" + k + "}", () => String(v)), text || "rex-effort: refused by the checkout policy");
const values = (g: GuardContext, more: Bag = {}) => ({
  name: g.member.name,
  checkout: g.checkout,
  owns: describeArea(g.member.owns),
  others: g.others.join(", ") || "nobody else",
  ...more,
});

/** A commit of `paths`: helpers do not commit; a writer commits only inside its area. */
export function commitVerdict(g: GuardContext, paths: string[]): Verdict {
  if (g.member.role === "helper") return { refuse: fill(g.texts.guard_helper_commit, values(g)), what: "commit" };
  const outside = paths.filter((p) => !inArea(p, g.member.owns));
  if (outside.length)
    return { refuse: fill(g.texts.guard_outside, values(g, { paths: outside.join(", ") })), what: "outside" };
  return {};
}

const ZERO = /^0+$/;
export interface RefUpdate {
  old: string;
  new: string;
  ref: string;
}
export function parseRefUpdates(input: string): RefUpdate[] {
  return input
    .split("\n")
    .map((l) => l.trim().split(" "))
    .filter((p) => p.length === 3)
    .map(([o, n, ref]) => ({ old: o!, new: n!, ref: ref! }));
}

/**
 * A reference-transaction in its prepared state. `headRef` is the branch HEAD points to (null when detached),
 * `branchRef` the checkout's own branch (HEAD is detached while a rebase runs), `current` HEAD's commit now,
 * `parents` a commit's parents, `paths` what changed between two commits, `replaying` whether a rebase or `git am`
 * is under way, `origHead` where it started, `fresh` whether no ref holds a commit yet. A commit just made (also an
 * amend or a cherry-pick) is checked by area. A merge, a fast-forward, and the commits a rebase replays on a detached
 * HEAD carry other blocks' changes: a writer's are reported once the branch moves, a helper's refused. A helper may
 * still abort a rebase.
 */
export function refVerdict(
  g: GuardContext,
  updates: RefUpdate[],
  git: {
    headRef: string | null;
    branchRef?: string | null;
    current: string | null;
    parents: (commit: string) => string[];
    paths: (old: string, next: string) => string[];
    replaying?: () => boolean;
    origHead?: () => string | null;
    fresh?: (commit: string) => boolean;
  },
): Verdict {
  const shared = g.others.length > 0;
  const reports: Verdict[] = [];
  for (const u of updates) {
    if (u.new.startsWith("ref:") || u.old.startsWith("ref:")) continue; // a branch switch: post-checkout reports it
    if (u.ref === "refs/stash") {
      if (!ZERO.test(u.new) && (g.member.role === "helper" || shared))
        return { refuse: fill(g.texts.guard_stash, values(g)), what: "stash" };
      continue;
    }
    const onBranch = u.ref === (git.headRef ?? git.branchRef ?? null);
    const detachedHead = git.headRef === null && u.ref === "HEAD";
    if ((!onBranch && !detachedHead) || ZERO.test(u.new)) continue;
    const old = ZERO.test(u.old) ? git.current : u.old;
    if (!old) continue; // the first commit of a branch
    if (old === u.new) continue;
    if (g.member.role === "helper" && u.new === git.origHead?.()) continue; // `rebase --abort`: back where it started
    if (detachedHead && git.replaying?.()) {
      // A rebase replaying commits, other blocks' among them: refusing one would stop it half done.
      if (g.member.role === "helper") return { refuse: fill(g.texts.guard_helper_commit, values(g)), what: "commit" };
      continue;
    }
    const ps = git.parents(u.new);
    const amend = ps.length === 1 && ps[0] !== old && git.parents(old)[0] === ps[0];
    if ((ps.length === 1 && ps[0] === old) || amend) {
      const v = commitVerdict(g, git.paths(ps[0]!, u.new));
      if (!v.refuse) continue;
      // A fast-forward to one fetched commit has the same shape, and Git has changed the files by now: only a commit
      // no ref holds yet is this block's own.
      if (amend || git.fresh?.(u.new) !== false) return v;
    }
    if (ps.length > 1 && ps[0] === old && g.member.role === "helper")
      return { refuse: fill(g.texts.guard_helper_commit, values(g)), what: "commit" };
    // Not a commit: a merge, a reset, a rebase finishing, or a detached checkout. Git has changed the files by now.
    if (g.member.role === "helper" && onBranch) return { refuse: fill(g.texts.guard_reset, values(g, { ref: u.ref })), what: "reset" };
    if (shared || g.member.role === "helper") reports.push({ report: fill(g.texts.guard_moved, values(g, { ref: u.ref })), what: "moved" });
  }
  return reports[0] ?? {};
}

/** post-checkout after a branch checkout: a switch away from the checkout's branch cannot be refused, only told. */
export function switchVerdict(g: GuardContext, was: string | null, now: string | null, replaying = false): Verdict {
  // A rebase detaches HEAD while it runs and puts the branch back at the end: that is not a switch.
  if (!was || was === now || replaying || (!g.others.length && g.member.role !== "helper")) return {};
  return { report: fill(g.texts.guard_switch, values(g, { was, now: now || "a detached HEAD" })), what: "switch" };
}

/** An edit by an agent harness (Claude's Edit or Write): refused outside the block's own area. */
export function editVerdict(g: GuardContext, path: string, owners: string[]): Verdict {
  if (inArea(path, g.member.owns)) return {};
  return {
    refuse: fill(g.texts.edit_outside, values(g, { path, owner: owners.join(", ") || "no one" })),
    what: "edit",
  };
}

// ---- The guard: Git hooks for one checkout, in the effort's state folder. ----

/** Every hook Git runs. The guard has a file for each so the checkout's own hooks keep running. */
export const HOOKS = [
  "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg",
  "commit-msg", "post-commit", "pre-rebase", "post-checkout", "post-merge", "pre-push", "pre-receive", "update",
  "proc-receive", "post-receive", "post-update", "reference-transaction", "push-to-checkout", "pre-auto-gc",
  "post-rewrite", "sendemail-validate", "fsmonitor-watchman", "p4-changelist", "p4-prepare-changelist",
  "p4-post-changelist", "p4-pre-submit", "post-index-change",
];
export const GUARDED = ["pre-commit", "reference-transaction", "post-checkout"];
export const REFUSED = 10; // the guard's exit status when it refuses

export const guardScript = fileURLToPath(new URL("./guard.ts", import.meta.url));

export function guardDir(stateDir: string, checkout: string): string {
  const slug = basename(checkout).replace(/[^A-Za-z0-9_.-]+/g, "-") || "checkout";
  return join(stateDir, "guards", slug + "-" + createHash("sha256").update(checkout).digest("hex").slice(0, 8));
}

const q = (s: string) => "'" + s.replaceAll("'", "'\"'\"'") + "'";
export function hookText(original: string, node: string, script: string): string {
  const guard = `ELECTRON_RUN_AS_NODE=1 "\${REX_EFFORT_NODE:-${node}}" ${q(script)} "$hook" "$here"`;
  return `#!/bin/sh
# Written by rex-effort: the guard of a checkout several blocks share (rex-effort checkouts). It refuses what the
# checkout policy forbids for the block running Git ($REX_BLOCK), then runs the hook this checkout had before.
here=\${0%/*}
hook=\${0##*/}
original=${q(original)}
if [ -n "$REX_BLOCK" ]; then
  case "$hook" in
    reference-transaction)
      input=$(cat)
      # Only HEAD, a branch or the stash is judged: a fetch updates hundreds of other refs.
      case "$1 $input" in "prepared "*" HEAD"*|"prepared "*" refs/heads/"*|"prepared "*" refs/stash"*)
        printf '%s\\n' "$input" | ${guard} "$@"
        [ $? = ${REFUSED} ] && exit 1;;
      esac
      if [ -x "$original/$hook" ]; then printf '%s\\n' "$input" | REX_BLOCK= "$original/$hook" "$@"; exit $?; fi
      exit 0;;
    pre-commit|post-checkout)
      ${guard} "$@" </dev/null
      [ $? = ${REFUSED} ] && exit 1;;
  esac
fi
# The checkout's own hooks (lint-staged's backup stash, say) are not the block's doing: run them unguarded.
[ -x "$original/$hook" ] && REX_BLOCK= exec "$original/$hook" "$@"
exit 0
`;
}

/** The Node the hooks run: this one, by a path that survives a Homebrew upgrade. */
export function nodePath(exec = process.execPath): string {
  const m = /^(.*)\/Cellar\/node(?:@\d+)?\/[^/]+\/bin\/node$/.exec(exec);
  return m && existsSync(m[1] + "/bin/node") ? m[1] + "/bin/node" : exec;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...commandTimeout() }).trim();
const tryGit = (cwd: string, ...args: string[]): string | null => {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
};

export interface Registry {
  checkout: string;
  branch: string | null; // the branch the checkout had when the guard was written: a switch away is reported
  effort: string;
  state: string; // the effort's state file: the guard records what it refuses or reports next to it
  original: string; // the hooks folder Git used for this checkout before
  previous: string | null; // the worktree's own core.hooksPath before, put back on removal
  texts: Bag;
  members: Policy;
}

export function readRegistry(dir: string): Registry | null {
  try {
    return JSON.parse(readFileSync(join(dir, "policy.json"), "utf8"));
  } catch {
    return null;
  }
}

/** The guard folder a checkout uses, if rex-effort wrote it. */
export function guardOf(checkout: string, accept?: (directory: string, checkout: string) => boolean): string | null {
  const path = tryGit(checkout, "config", "--worktree", "--get", "core.hooksPath");
  const reg = path && (!accept || accept(path, checkout)) ? readRegistry(path) : null;
  return path && reg && sameDir(reg.checkout, checkout) ? path : null;
}

/** Whether two paths are one folder, whatever symlink either goes through. */
export function sameDir(a: string, b: string): boolean {
  try {
    return a === b || realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

const pointBack = (worktree: string, previous: string | null) =>
  tryGit(worktree, "config", "--worktree", ...(previous ? ["core.hooksPath", previous] : ["--unset", "core.hooksPath"]));

/**
 * `git worktree add` copies the main checkout's per-worktree settings into the new worktree (Git 2.36+), its guard
 * among them: point a worktree that uses another checkout's guard back at the hooks that checkout had before.
 */
export function dropInheritedGuard(worktree: string) {
  const path = tryGit(worktree, "config", "--worktree", "--get", "core.hooksPath");
  const reg = path ? readRegistry(path) : null;
  if (reg && !sameDir(reg.checkout, worktree)) pointBack(worktree, reg.previous);
}

/**
 * Turn on extensions.worktreeConfig the way Git's documentation (and `git sparse-checkout`) does: a `core.bare = true`
 * or `core.worktree` in the shared config moves to the main worktree's own config first. Left in the shared config,
 * a bare repository's `core.bare` would apply to every linked worktree and break them all.
 */
export function enableWorktreeConfig(checkout: string) {
  if (tryGit(checkout, "config", "--type=bool", "--get", "extensions.worktreeConfig") === "true") return;
  const common = git(checkout, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const shared = join(common, "config"),
    own = join(common, "config.worktree");
  const bare = tryGit(checkout, "config", "--file", shared, "--type=bool", "--get", "core.bare");
  if (bare === "true") {
    git(checkout, "config", "--file", own, "core.bare", "true");
    git(checkout, "config", "--file", shared, "--unset", "core.bare");
  }
  const worktree = tryGit(checkout, "config", "--file", shared, "--get", "core.worktree");
  if (worktree !== null) {
    git(checkout, "config", "--file", own, "core.worktree", worktree);
    git(checkout, "config", "--file", shared, "--unset", "core.worktree");
  }
  git(checkout, "config", "--file", shared, "extensions.worktreeConfig", "true");
}

/**
 * Write the guard for one checkout and point that worktree (only) at it: extensions.worktreeConfig and a per-worktree
 * core.hooksPath, so other worktrees and the user's own hooks configuration stay as they are.
 */
export function installGuard(o: { stateDir: string; checkout: string; effort: string; state: string; texts: Bag; members: Policy; node?: string }): string {
  const dir = guardDir(o.stateDir, o.checkout);
  const old = readRegistry(dir);
  enableWorktreeConfig(o.checkout);
  dropInheritedGuard(o.checkout);
  let previous = old ? old.previous : tryGit(o.checkout, "config", "--worktree", "--get", "core.hooksPath");
  if (previous === dir) previous = null;
  let original = old?.original;
  if (!original) {
    const set = (previous ?? tryGit(o.checkout, "config", "--get", "core.hooksPath"));
    const common = git(o.checkout, "rev-parse", "--path-format=absolute", "--git-common-dir");
    original = set && set !== dir ? resolve(o.checkout, set.replace(/^~(?=\/)/, process.env.HOME || "~")) : join(common, "hooks");
  }
  mkdirSync(dir, { recursive: true });
  const text = hookText(original, o.node ?? nodePath(), guardScript);
  for (const h of HOOKS) {
    // A push-to-checkout hook replaces Git's own update of a pushed-to checkout: only stand in for one that exists.
    if (h === "push-to-checkout" && !existsSync(join(original, h))) {
      rmSync(join(dir, h), { force: true });
      continue;
    }
    writeFileSync(join(dir, h), text);
    chmodSync(join(dir, h), 0o755);
  }
  const reg: Registry = {
    checkout: o.checkout,
    branch: tryGit(o.checkout, "branch", "--show-current") || null,
    effort: o.effort,
    state: o.state,
    original,
    previous,
    texts: o.texts,
    members: o.members,
  };
  const tmp = join(dir, ".policy.json.tmp");
  writeFileSync(tmp, JSON.stringify(reg, null, 2) + "\n");
  renameSync(tmp, join(dir, "policy.json"));
  git(o.checkout, "config", "--worktree", "core.hooksPath", dir);
  return dir;
}

/**
 * Point a checkout back at the hooks it had, and delete its guard. So is every worktree that got the guard with the
 * main checkout's settings. A checkout already gone needs nothing.
 */
export function removeGuard(dir: string): string | null {
  const reg = readRegistry(dir);
  if (!reg) return null;
  const worktrees = existsSync(reg.checkout) ? (tryGit(reg.checkout, "worktree", "list", "--porcelain", "-z") ?? "") : "";
  for (const w of worktrees.split("\0"))
    if (w.startsWith("worktree ") && tryGit(w.slice(9), "config", "--worktree", "--get", "core.hooksPath") === dir)
      pointBack(w.slice(9), reg.previous);
  rmSync(dir, { recursive: true, force: true });
  return reg.checkout;
}

/**
 * The policy of one checkout for the blocks working there now: what was recorded for each (by its id or an earlier
 * Rex block it ran in), else its default part. Blocks that left the checkout drop out.
 */
export function policyFor(saved: Policy | undefined, here: Bag[], spawned: Bag = {}): Policy {
  const out: Policy = {};
  for (const b of here) {
    const hit = memberOf(saved, b.chain?.length ? [...b.chain].reverse() : [b.id]);
    const sp = spawned[b.id] ?? b.spawn;
    out[b.id] = hit
      ? { ...hit[1], name: b.name }
      : { name: b.name, role: sp?.checkout_role ?? defaultRole(b, sp), owns: sp?.owns ?? [] };
  }
  return out;
}

/** Whether a checkout needs its guard: more than one block, a helper, or an area to keep to. */
export const needsGuard = (policy: Policy) =>
  Object.keys(policy).length > 1 || Object.values(policy).some((m) => m.role === "helper" || m.owns.length);
