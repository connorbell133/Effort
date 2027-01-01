// Checkout policy: where a burst (and a new effort's orchestrator) may work. Set in burst.json `checkout_policy`
// (global, per effort, per project); every word said to an agent about it is in burst.json `texts`.
import { commandTimeout } from "./commandDeadline.ts";
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { Bag } from "./core.ts";
import { burstSlug } from "../shared/effort.ts";
import { fill } from "./burst.ts";
import { bootstrapNewWorktree, withGitWorktreeAdd, type Bootstrap, type BootstrapResult } from "./checkoutRuntime.ts";
import { jjOnly, repoOf, topLevel } from "./gitinfo.ts";
import { blockChain } from "../shared/blockChain.ts";
import { audience } from "./audience.ts";
import { clashes, describeArea, handOver, parseOwns, policyFor, type Member } from "./ownership.ts";
import { validCheckoutCap } from "./projectConfig.ts";

const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", ...commandTimeout() });

export const MODES = ["automatic", "ask", "manual"] as const;
export type Mode = (typeof MODES)[number];
export interface Policy {
  mode: Mode;
  max_checkouts: number; // 0: no cap
  protected: string[]; // "main" (each repository's main checkout) or checkout paths
  pinned: string[]; // checkout paths a writing burst reuses before a new worktree is made
}

const expandHome = (p: string, home: string) => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p);
const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
const isDir = (p: string) => !!statSync(p, { throwIfNoEntry: false })?.isDirectory();

/** The policy in effect, with anything unset or malformed read as the built-in default. */
export function policyOf(c: Bag, home = process.env.HOME || ""): Policy {
  const raw: Bag = c.checkout_policy && typeof c.checkout_policy === "object" ? c.checkout_policy : {};
  const mode = MODES.includes(raw.mode) ? raw.mode : "automatic";
  // Plain text (config set KEY main,~/repo) is a comma list, as in Settings; an empty one is unset.
  const list = (v: unknown) => {
    const l = (typeof v === "string" ? v.split(",").map((s) => s.trim()) : Array.isArray(v) ? v : []).filter((s): s is string => typeof s === "string" && !!s);
    return Array.isArray(v) || l.length ? l : null;
  };
  // A malformed cap is refused on write and reported by `problems`; one written by hand still reads as the default.
  const max = Number(raw.max_checkouts);
  return {
    mode,
    max_checkouts: validCheckoutCap(max) ? max : 0,
    protected: list(raw.protected)?.map((p) => (p === "main" ? p : expandHome(p, home))) ?? ["main"],
    pinned: (list(raw.pinned) ?? []).map((p) => expandHome(p, home)),
  };
}

/** Did the caller say where the burst works? A profile with its own folder counts: that was chosen in config. */
export function explicitChoice(p: Bag, a: Bag): boolean {
  return !!(a.repo || a.dir || a.in || a.fork || a.as || p.dir);
}

/** Is this checkout one no burst may write in? */
export function protectedCheckout(policy: Policy, top: string, isMain: boolean): boolean {
  return (isMain && policy.protected.includes("main")) || policy.protected.some((p) => p !== "main" && real(p) === top);
}

/** The same for a checkout found on disk: protected itself, or a submodule inside a protected checkout. */
function protectedAt(policy: Policy, top: string): boolean {
  for (let t = top; t; t = git(t, "rev-parse", "--show-superproject-working-tree").stdout?.trim() || "")
    if (protectedCheckout(policy, t, !jjOnly(t) && repoOf(t)[0] === t)) return true;
  return false;
}

export type Refusal = "protected" | "writer" | "manual" | "ask" | "cap";
/** Pure: why the policy refuses a burst, or null. Order: what is never allowed first, then what needs a choice. */
export function verdict(v: {
  policy: Policy;
  explicit: boolean;
  approved: boolean;
  writes: boolean; // a writer in an existing checkout (not a helper)
  protectedTarget: boolean;
  clash?: boolean; // a writer of that checkout already writes the area this burst would write
  newCheckout: boolean;
  inUse: number; // checkouts made by this effort's bursts that a live block works in
}): Refusal | null {
  if (v.writes && v.protectedTarget) return "protected";
  if (v.writes && v.clash) return "writer";
  if (v.policy.mode === "manual" && !v.explicit) return "manual";
  if (v.policy.mode === "ask" && !v.explicit && !v.approved) return "ask";
  if (v.newCheckout && v.policy.max_checkouts && v.inUse >= v.policy.max_checkouts) return "cap";
  return null;
}

/** The ref a new checkout starts from by default: the remote default branch (origin/main), or HEAD with no origin. */
export function remoteDefault(main: string, fetch: boolean): { ref: string; warning: string } {
  const git = (...args: string[]) =>
    spawnSync("git", ["-C", main, ...args], {
      encoding: "utf8",
      ...commandTimeout(60_000),
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  if (!git("remote").stdout?.split("\n").includes("origin")) return { ref: "HEAD", warning: "" };
  let warning = "";
  if (fetch) {
    const f = git("fetch", "-q", "origin");
    if (f.status !== 0)
      warning = "could not fetch origin (" + (f.stderr || f.error?.message || "timed out").trim().split("\n")[0] + "): using the last fetched";
  }
  const head = git("symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD").stdout?.trim();
  // origin/HEAD outlives a default branch renamed on the remote: trust it only while its branch is still there.
  if (head && git("show-ref", "-q", "--verify", "refs/remotes/" + head).status === 0) return { ref: head, warning };
  for (const b of ["main", "master"])
    if (git("show-ref", "-q", "--verify", "refs/remotes/origin/" + b).status === 0) return { ref: "origin/" + b, warning };
  return { ref: "HEAD", warning: warning || "origin has no default branch fetched: starting from HEAD" };
}

/**
 * Free a pinned checkout whose branch's PR merged, for the next burst: detach it at the remote default branch and
 * delete the branch, if it still points at `tip`. Sweep does this instead of removing the checkout. Returns that ref.
 */
export function freePinned(path: string, br: string, tip: string): string {
  const main = repoOf(path)[0] || path;
  const base = remoteDefault(main, false).ref;
  const git = (...args: string[]) => {
    // Upkeep, not the calling block's change: a shared checkout's guard does not judge it.
    const { REX_BLOCK: _, ...env } = process.env;
    const r = spawnSync("git", ["-C", path, ...args], { encoding: "utf8", env });
    if (r.status !== 0) throw Error(r.stderr.trim() || "git " + args[0] + " failed");
  };
  git("switch", "-q", "--detach", "--no-overwrite-ignore", base);
  git("update-ref", "-d", "refs/heads/" + br, tip);
  return base;
}

/**
 * Burst flags that name where it works in two ways at once: the refusal, or null. `--after` has its own list
 * (queue.ts queueBurst): a queued burst starts in the block's checkout, on its branch.
 */
export function burstFlagClash(a: Bag): string | null {
  const places = [a.repo && "--repo", a.dir && "--dir", a.in && "--in"].filter(Boolean);
  if (a.move_to && !a.replace) return "--move-to requires --replace BLOCK";
  if (places.length > 1) return "give one of --in, --dir or --repo";
  if (a.replace && (places.length || a.fork))
    return "--replace starts in the replaced block's checkout: drop " + [...places, a.fork && "--fork"].filter(Boolean).join(" / ");
  if (a.replace && a.after) return "--after queues a new burst and --replace starts one now: use one of them";
  if (a.fork && places.length) return "give --fork, or " + places.join(" / ") + ", not both";
  if (a.fork && a.as === "helper") return "--fork makes a checkout of the burst's own: it is its writer, drop --as helper";
  return null;
}
/** Does the burst write where it works? `--as` says so; else a shared profile, or the helper it replaces, only helps. */
export const burstWrites = (p: Bag, a: Bag): boolean => (a.as ? a.as !== "helper" : !(p.shared || a.replaces?.shared));

/** Checkouts made by this effort's bursts (a `--repo` worktree, a fork) that a live block works in. */
export const checkoutsInUse = (blocks: Bag[], spawned: Bag): number =>
  new Set(
    // Every worktree a burst made counts, whatever role its process reads as; a pinned checkout was not made.
    blocks.filter((b) => spawned[b.id]?.base_commit && spawned[b.id]?.dir && !spawned[b.id].pinned).map((b) => spawned[b.id].dir),
  ).size;

/**
 * `burst --fork` makes its checkout before the burst starts: the fork is the burst's explicit choice, so only the cap
 * on checkouts can refuse it. The reason, or null.
 */
export function forkRefusal(c: Bag, blocks: Bag[], spawned: Bag, name: string, checkout: string): string | null {
  const policy = policyOf(c),
    inUse = checkoutsInUse(blocks, spawned);
  const why = verdict({ policy, explicit: true, approved: true, writes: false, protectedTarget: false, newCheckout: true, inUse });
  if (!why) return null;
  const layout: Layout = { policy: policy.mode, checkout, new: true, role: "writer", branch: null, base: null, base_commit: null, others: [], pinned: false, approved: false, refused: null };
  return refusal(c, policy, why, layout, name, { inUse });
}

/** Where a burst works, as `burst --check` reports it and as the policy judges it. */
export interface Layout {
  policy: Mode;
  checkout: string; // the checkout the block works in (a new worktree's path before it exists)
  new: boolean; // a new worktree is made for it
  role: "writer" | "helper";
  branch: string | null;
  base: string | null; // the ref it starts from (a new worktree), or null
  base_commit: string | null; // that ref's commit, or the existing checkout's HEAD
  others: string[]; // blocks already working in that checkout
  pinned: boolean; // a pinned checkout reused
  approved: boolean;
  refused: string | null; // the reason, in the policy's own words, or null
  refusal?: Refusal; // which rule refused it, when one did
}

/**
 * The writers of an existing checkout whose area overlaps what this burst would write there. The one rule `burst`
 * enforces and `burst --check` reports: a checkout's writers split it by file area, and a second writer of the same
 * area is refused. `state` is the effort's (its `checkout_policy` and `predecessors`).
 */
export function writerClashes(o: {
  here: Bag[]; // live blocks working in the checkout
  checkout: string;
  a: Bag;
  state: Bag;
  spawned: Bag;
}): { clash: Member[]; owns: string[] } {
  const { here, checkout, a, state, spawned } = o;
  let owns = parseOwns(a.owns, checkout);
  if (!owns.length && a.replaces?.owns?.length) owns = a.replaces.owns;
  const chained = here.map((b) => ({ ...b, chain: blockChain(state, b.id) }));
  // A queued burst takes over the checkout of the accepted block it was queued after: that block helps there from now on.
  return { clash: clashes(handOver(policyFor(state.checkout_policy?.[checkout], chained, spawned), a.takeover), owns), owns };
}

/**
 * Decide where a burst works under the checkout policy. `src` and `useDir` are where the flags and profile point;
 * `blocks` are the session's blocks with roles; `elsewhere` the blocks of every other Rex session (read only when a
 * pinned checkout is otherwise free); `spawned` the state's burst records.
 */
export function planCheckout(o: {
  c: Bag;
  p: Bag;
  a: Bag;
  src: string;
  useDir: boolean;
  blocks: Bag[];
  elsewhere?: () => Bag[];
  spawned: Bag;
  /** The effort's state, for the parts its blocks already have in a checkout. Without it, the default parts. */
  state?: Bag;
  name: string;
  worktrees: string;
  fetch: boolean;
  warn?: (s: string) => void;
}): Layout & { useDir: boolean; src: string; owns: string[] } {
  const { c, p, a, spawned, name } = o;
  // A replacement's predecessor leaves the checkout as it starts: it is no other block there.
  const blocks = a.replaces ? o.blocks.filter((b) => b.id !== a.replaces.id) : o.blocks;
  const policy = policyOf(c),
    explicit = explicitChoice(p, a),
    approved = !!a.approved;
  let { src, useDir } = o;
  const live = blocks.filter((b) => ["agent", "orchestrator"].includes(b.role));
  const tops = new Map(live.map((b) => [b, b.top ?? topLevel(b.cwd)]));
  const there = (top: string | null) => (top ? live.filter((b) => tops.get(b) === top).map((b) => b.name) : []);
  const writes = burstWrites(p, a);
  const inUse = checkoutsInUse(blocks, spawned);
  const slug = burstSlug(name);
  let checkout: string, branch: string | null, base: string | null = null, commit: string | null = null;
  let pinned = false;
  if (useDir) {
    const top = isDir(src) ? topLevel(real(src)) : null;
    checkout = top || (isDir(src) ? real(src) : src);
    const rev = top && !jjOnly(top) ? git(top, "rev-parse", "-q", "--verify", "HEAD") : null;
    commit = rev?.status === 0 ? rev.stdout.trim() : null;
    branch = top && !jjOnly(top) ? git(top, "branch", "--show-current").stdout?.trim() || null : null;
  } else {
    const main = repoOf(src)[0] || src;
    checkout = join(o.worktrees, basename(main) + "-" + slug);
    branch = a.branch || slug;
    // An explicit --base wins; otherwise the latest remote default branch, except under manual (HEAD, as before).
    if (a.base) base = a.base;
    else if (policy.mode === "manual") base = "HEAD";
    else {
      // No fetch for a burst refused whatever the layout: a pinned checkout may still spare it the cap.
      const refused = verdict({ policy, explicit, approved, writes: false, protectedTarget: false, newCheckout: !policy.pinned.length, inUse });
      const d = remoteDefault(main, o.fetch && !refused);
      if (d.warning) o.warn?.(d.warning);
      base = d.ref;
    }
    const at = a.from_orchestrator && !a.repo ? src : main;
    const rev = git(at, "rev-parse", "-q", "--verify", "--end-of-options", base + "^{commit}");
    commit = rev.status === 0 ? rev.stdout.trim() : null;
    // A writer with no checkout named reuses a pinned checkout of the same repository before a new one is made, on a
    // new branch from the base: only when no block in any session works there, it is clean, and its HEAD is in the base.
    if (writes && !explicit && commit && policy.pinned.length) {
      let other: string[] | undefined;
      const busy = (top: string) =>
        (other ??= (o.elsewhere?.() ?? []).filter((b) => b.cwd).map((b) => real(b.cwd))).some((d) => d === top || d.startsWith(top + sep));
      const free = policy.pinned
        .map((d) => (isDir(d) ? topLevel(real(d)) : null))
        .find(
          (top) =>
            top &&
            !jjOnly(top) &&
            repoOf(top)[0] === main &&
            !there(top).length &&
            !protectedCheckout(policy, top, main === top) &&
            git(top, "--no-optional-locks", "status", "--porcelain").stdout === "" &&
            git(top, "merge-base", "--is-ancestor", "HEAD", commit!).status === 0 &&
            !busy(top),
        );
      if (free) [src, useDir, pinned, checkout] = [free, true, true, free];
    }
  }
  const others = useDir ? there(checkout) : [];
  let owns: string[] = [], clash: Member[] = [];
  if (useDir) {
    const here = live.filter((b) => tops.get(b) === checkout && others.includes(b.name));
    ({ owns, clash } = writerClashes({ here, checkout, a, state: o.state ?? { spawned }, spawned }));
  }
  // A new worktree, or a new branch in a pinned checkout, must not exist yet: names that differ only in case, spaces
  // or punctuation ("a." and "-a") share a slug, and so a branch and worktree.
  const taken = !useDir || pinned ? newCheckoutTaken(c, { name, checkout, branch, main: repoOf(src)[0] || src, pinned, spawned }) : null;
  const layout: Layout = {
    policy: policy.mode,
    checkout,
    new: !useDir,
    role: useDir && !writes ? "helper" : "writer",
    branch,
    base,
    base_commit: commit,
    others,
    pinned,
    approved,
    refused: null,
  };
  const why = verdict({
    policy,
    explicit,
    approved,
    writes: useDir && writes,
    // A replacement takes over its predecessor's existing part.
    protectedTarget: useDir && (!a.replaces || !!a.move_to) && protectedAt(policy, checkout),
    clash: clash.length > 0,
    newCheckout: !useDir,
    inUse,
  });
  if (taken) layout.refused = taken;
  else if (why) {
    layout.refusal = why;
    layout.refused = refusal(c, policy, why, layout, name, { inUse, clash, owns });
  }
  return { ...layout, useDir, src, owns };
}

/**
 * Why a burst can't make its new worktree `checkout` (unless `pinned`) or its new branch `branch` in `main`: either is
 * already there, the burst that made it named when a state record has it. texts.checkout_taken; null when both are free.
 * `burst --check`, the burst dialog and the launch itself all ask this, so a name the check passes never fails to start.
 */
export function newCheckoutTaken(
  c: Bag,
  o: { name: string; checkout: string; branch: string | null; main: string; pinned?: boolean; spawned?: Bag },
): string | null {
  const records = Object.values(o.spawned || {}) as Bag[];
  const sameDir = (d: unknown) => typeof d === "string" && (d === o.checkout || real(d) === real(o.checkout));
  let which: "worktree" | "branch", owner: Bag | undefined;
  if (!o.pinned && existsSync(o.checkout)) {
    which = "worktree";
    owner = records.find((r) => sameDir(r.dir));
  } else if (o.branch && git(o.main, "show-ref", "-q", "--verify", "refs/heads/" + o.branch).status === 0) {
    which = "branch";
    owner = records.find((r) => r.branch === o.branch && (!r.dir || !isDir(r.dir) || repoOf(r.dir)[0] === o.main));
  } else return null;
  const t = c.texts, where = { checkout: o.checkout, branch: o.branch ?? "", main: o.main };
  return fill(t.checkout_taken, {
    name: o.name,
    what: fill(t.checkout_taken_what[which], where),
    owner: owner?.name ? fill(t.checkout_taken_by, { burst: owner.name }) : "",
  });
}

/** The layout in plain words, from texts.checkout_layout. */
export function layoutText(c: Bag, l: Layout, name: string): string {
  const t = c.texts.checkout_layout;
  return fill(l.new ? t.new : l.pinned ? t.pinned : t.join, {
    name,
    checkout: l.checkout,
    branch: l.branch ?? "(none)",
    base: l.base ?? "HEAD",
    commit: l.base_commit ? l.base_commit.slice(0, 10) : "unknown",
    role: l.role,
    others: l.others.length ? fill(t.others, { blocks: l.others.join(", ") }) : "",
  });
}

/**
 * The refusal in its reader's words (audience.ts): `texts.checkout_reasons` inside `checkout_refused` for the CLI, and
 * `checkout_reasons_app` inside `checkout_refused_app` for the app, whose dialog has no flags. One rule, two wordings.
 */
export function refusal(
  c: Bag, policy: Policy, why: Refusal, l: Layout, name: string, facts: { inUse: number; clash?: Member[]; owns?: string[] },
): string {
  const t = c.texts,
    app = audience() === "app";
  const clash = facts.clash ?? [];
  const reason = fill((app ? t.checkout_reasons_app : t.checkout_reasons)[why], {
    layout: layoutText(c, l, name),
    checkout: l.checkout,
    others: l.others.join(", "),
    writers: clash.map((m) => fill(t.checkout_writer, { name: m.name, area: describeArea(m.owns) })).join("; "),
    overlap: facts.owns?.length ? fill(t.checkout_overlap, { area: describeArea(facts.owns) }) : "",
    own: fill(jjOnly(l.checkout) ? t.checkout_own.jj : t.checkout_own.git, { checkout: l.checkout }),
    n: facts.inUse,
    max: policy.max_checkouts,
  });
  return fill(app ? t.checkout_refused_app : t.checkout_refused, { mode: policy.mode, reason });
}

/** What the orchestrator is told about the policy when it starts. */
export function policyText(c: Bag): string {
  const policy = policyOf(c),
    t = c.texts;
  return fill(t.checkout_policy, {
    mode: policy.mode,
    rule: t.checkout_policy_rules[policy.mode],
    protected: policy.protected.map((p) => (p === "main" ? t.checkout_main : p)).join(", ") || "none",
    cap: policy.max_checkouts ? fill(t.checkout_cap, { max: policy.max_checkouts }) : "",
  });
}

/** A new effort's own checkout, as recorded in its config (`own_checkout`). */
export interface OwnCheckout {
  path: string;
  branch: string;
  base: string;
  base_commit: string;
  parent_checkout: string; // the project checkout it was made from
  main: string;
  /** The project's checkout bootstrap, when it has one: what was copied in and how its setup went. */
  bootstrap?: BootstrapResult;
}

/**
 * Make a new effort's own worktree when the policy is automatic (or --base is given), unless --in-place. Null when the
 * orchestrator starts in the project's checkout itself: in place, not a Git checkout, a jj workspace, or no commit yet.
 */
export async function makeEffortCheckout(
  c: Bag,
  checkout: string,
  name: string,
  a: Bag,
  worktrees: string,
  warn: (s: string) => void = () => {},
  bootstrap: (main: string) => Bootstrap | null = () => null,
): Promise<OwnCheckout | null> {
  if (a.in_place && a.base) throw Error("give --base or --in-place, not both");
  if (a.in_place || (policyOf(c).mode !== "automatic" && !a.base)) return null;
  const main = repoOf(checkout)[0];
  if (!main || jjOnly(checkout)) {
    if (a.base) throw Error(checkout + " is not a Git checkout: --base needs one");
    return null;
  }
  const git = (...args: string[]) => spawnSync("git", ["-C", main, ...args], { encoding: "utf8" });
  if (git("rev-parse", "-q", "--verify", "HEAD").status !== 0 && !a.base) return null; // no commit to start from
  let base = a.base as string | undefined;
  if (!base) {
    const d = remoteDefault(main, true);
    if (d.warning) warn(d.warning);
    base = d.ref;
  }
  const rev = git("rev-parse", "-q", "--verify", "--end-of-options", base + "^{commit}");
  if (rev.status !== 0) throw Error("--base " + base + ": no such commit in " + main);
  const slug = burstSlug(name);
  const path = join(worktrees, basename(main) + "-" + slug);
  if (existsSync(path)) throw Error(path + " exists: name the effort differently, or start it in place with --in-place");
  if (git("show-ref", "-q", "--verify", "refs/heads/" + slug).status === 0)
    throw Error("a branch " + slug + " exists in " + main + ": name the effort differently, or start it in place with --in-place");
  const commit = rev.stdout.trim();
  await withGitWorktreeAdd(main, { branch: slug, commit, path }, () => {
    const made = git("worktree", "add", "-q", "-b", slug, path, commit);
    if (made.status !== 0) throw Error("git worktree add: " + (made.stderr || "").trim().slice(0, 500));
  }, a.provisioning?.signal);
  // The project's bootstrap (ignored files such as .env, then its setup command), as a burst's new worktree gets.
  const { boot } = await bootstrapNewWorktree(main, topLevel(checkout) || main, path, slug, commit, bootstrap(main));
  return { path: realpathSync(path), branch: slug, base, base_commit: commit, parent_checkout: checkout, main, ...(boot ? { bootstrap: boot } : {}) };
}

/** Where the orchestrator starts in its own worktree: the folder --repo named, at the same place in the worktree. */
export function effortStart(own: OwnCheckout): string {
  const top = topLevel(own.parent_checkout);
  const rel = top ? relative(top, own.parent_checkout) : "";
  const at = rel && !rel.startsWith("..") && !isAbsolute(rel) ? join(own.path, rel) : own.path;
  return isDir(at) ? at : own.path;
}

/** Undo makeEffortCheckout when the effort could not start, only while nothing was done in it. */
export function removeEffortCheckout(own: OwnCheckout) {
  const at = (cwd: string, ...args: string[]) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (at(own.path, "rev-parse", "HEAD").stdout?.trim() !== own.base_commit) return;
  // Ignored files are the agent's unless the bootstrap put them there: then only they are lost, and they are copies.
  if (at(own.path, "status", "--porcelain", ...(own.bootstrap ? [] : ["--ignored"])).stdout?.trim()) return;
  at(own.main, "worktree", "remove", own.path);
  at(own.main, "update-ref", "-d", "refs/heads/" + own.branch, own.base_commit);
}

/** What the orchestrator is told about its own checkout. */
export function ownCheckoutText(c: Bag, own: OwnCheckout): string {
  return fill(c.texts.effort_checkout, {
    checkout: own.path,
    branch: own.branch,
    base: own.base,
    commit: own.base_commit.slice(0, 10),
    main: own.main,
  });
}
