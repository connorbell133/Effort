// The checkout guard's hook entry: `node guard.ts HOOK GUARD_DIR HOOK_ARGS...`, run by the hook scripts ownership.ts
// writes. Exits REFUSED to make Git fail, 0 otherwise. A guard that cannot work never blocks Git: it warns.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { commandTimeout } from "./commandDeadline.ts";
import { loadState, record, type Bag } from "./core.ts";
import { blockChain } from "../shared/blockChain.ts";
import {
  commitVerdict,
  editVerdict,
  guardOf,
  inArea,
  parseRefUpdates,
  readRegistry,
  refVerdict,
  REFUSED,
  sameDir,
  switchVerdict,
  type GuardContext,
  type Registry,
  type Verdict,
} from "./ownership.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...commandTimeout() });
const tryGit = (cwd: string, ...args: string[]) => {
  try {
    return git(cwd, ...args).trim();
  } catch {
    return null;
  }
};

/** The member running Git: $REX_BLOCK, or a block it was before a harness switch or reopen. */
export function contextFor(reg: Registry, block: string | undefined, st?: Bag): (GuardContext & { id: string }) | null {
  if (!block) return null;
  let id = reg.members[block] ? block : null;
  if (!id && st) id = Object.keys(reg.members).find((m) => blockChain(st, m).at(-1) === block) ?? null;
  if (!id) return null;
  const member = reg.members[id]!;
  return {
    id,
    member,
    others: Object.entries(reg.members)
      .filter(([k]) => k !== id)
      .map(([, m]) => m.name),
    checkout: reg.checkout,
    texts: reg.texts,
  };
}

/**
 * The block a harness conversation is: the one whose recorded transcript is `session`. A Codex thread runs in the
 * Codex daemon, whose hooks get the $REX_BLOCK of whichever block started the daemon, or none.
 */
export function blockOfSession(st: Bag, session: string): string | undefined {
  return Object.entries<Bag>(st.transcripts ?? {}).find(([, t]) => t?.session_id === session)?.[0];
}

function load(reg: Registry, block: string | undefined, session?: string) {
  let ctx = session ? null : contextFor(reg, block);
  if (!ctx && (block || session)) {
    try {
      const st = loadState({ state: reg.state });
      // The recorded conversation decides before $REX_BLOCK, which a daemon's hooks inherit from another block.
      ctx = contextFor(reg, (session && blockOfSession(st, session)) || block, st);
    } catch {
      /* no state: only the recorded ids count */
    }
  }
  return ctx;
}

/** Record what the guard refused or reports, where the engine reads it (the effort's actions log). */
export function tell(
  reg: Registry, ctx: GuardContext & { id: string }, v: Verdict, details: Bag = {},
  warn: (message: string) => void = (message) => { process.stderr.write(message + "\n"); },
) {
  const message = v.refuse || v.report;
  if (!message) return;
  warn(message);
  try {
    record({ name: reg.effort, state: reg.state }, "guard", {
      block: ctx.id,
      name: ctx.member.name,
      checkout: reg.checkout,
      what: v.what,
      refused: !!v.refuse,
      text: v.refuse || v.report,
      ...details,
    });
  } catch {
    /* the refusal stands even if it cannot be recorded */
  }
}

/** Whether a rebase or `git am` is under way in the checkout. */
const replaying = (cwd: string) =>
  ["rebase-merge", "rebase-apply"].some((d) => {
    const p = tryGit(cwd, "rev-parse", "--path-format=absolute", "--git-path", d);
    return !!p && existsSync(p);
  });

export function decide(hook: string, reg: Registry, ctx: GuardContext, args: string[], input: string): Verdict {
  const cwd = reg.checkout;
  if (hook === "pre-commit")
    return commitVerdict(ctx, git(cwd, "diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean));
  if (hook === "reference-transaction")
    return refVerdict(ctx, parseRefUpdates(input), {
      headRef: tryGit(cwd, "symbolic-ref", "-q", "HEAD") || null,
      branchRef: reg.branch ? "refs/heads/" + reg.branch : null,
      current: tryGit(cwd, "rev-parse", "-q", "--verify", "HEAD") || null,
      parents: (c) => (tryGit(cwd, "rev-list", "--parents", "-n", "1", c) ?? "").split(" ").slice(1).filter(Boolean),
      paths: (old, next) => git(cwd, "diff", "--name-only", "-z", old, next).split("\0").filter(Boolean),
      replaying: () => replaying(cwd),
      origHead: () => {
        for (const d of ["rebase-merge", "rebase-apply"]) {
          try {
            return readFileSync(git(cwd, "rev-parse", "--path-format=absolute", "--git-path", d + "/orig-head").trim(), "utf8").trim();
          } catch {
            /* not that kind of rebase */
          }
        }
        return null;
      },
      fresh: (c) => !git(cwd, "for-each-ref", "--count=1", "--contains", c),
    });
  if (hook === "post-checkout" && args[2] === "1")
    return switchVerdict(ctx, reg.branch, tryGit(cwd, "branch", "--show-current") || null, replaying(cwd));
  return {};
}

/**
 * A harness edit of `path` (Claude's or Codex's PreToolUse) by `block`, or by the block whose conversation is
 * `session`: the verdict, or null when no guard covers that file.
 */
export type EditGuard = (directory: string, checkout: string) => boolean;
export function editCheck(
  path: string, block: string | undefined, session?: string, accept?: EditGuard,
): { reg: Registry; ctx: GuardContext & { id: string }; verdict: Verdict; rel: string } | null {
  let dir = dirname(path);
  let top: string | null = null;
  for (let i = 0; i < 64 && !top; i++) {
    top = tryGit(dir, "rev-parse", "--show-toplevel");
    if (!top) {
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  if (!top) return null;
  let real = path;
  try {
    real = join(realpathSync(dir), relative(dir, path));
  } catch {
    /* keep the path as given */
  }
  const gdir = guardOf(top, accept);
  const reg = gdir && readRegistry(gdir);
  if (!reg) return null;
  const ctx = load(reg, block, session);
  if (!ctx) return null;
  const rel = relative(reg.checkout, real);
  const owners = Object.values(reg.members)
    .filter((m) => m.role === "writer" && m.owns.length && inArea(rel, m.owns))
    .map((m) => m.name);
  return { reg, ctx, verdict: editVerdict(ctx, rel, owners), rel };
}

/** Find the effective checkout with the same global options Git will use before running the command. */
export function checkGitCommand(argv: string[], block: string | undefined): void {
  const globals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("-")) break;
    globals.push(arg);
    if (["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"].includes(arg) && argv[i + 1] !== undefined)
      globals.push(argv[++i]!);
  }
  let cmd = argv[globals.length] || "";
  const args = argv.slice(globals.length + 1);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(cmd) || args[0] === "--help") return;
  // Plain aliases such as "co" and "undo" use the same guard as their built-in command.
  const changesCheckout = ["switch", "checkout", "reset", "stash", "restore", "commit", "clean", "rebase", "pull"];
  if (!changesCheckout.includes(cmd)) {
    const alias = tryGit(process.cwd(), ...globals, "config", "--get", "alias." + cmd);
    if (alias && !alias.startsWith("!")) cmd = alias.split(/\s+/, 1)[0]!;
    if (!changesCheckout.includes(cmd)) return;
  }
  if (cmd === "stash" && ["list", "show"].includes(args[0] || "")) return;
  if (cmd === "rebase" && args.length === 1 && args[0] === "--abort") {
    process.exitCode = 11; // Git must be able to run its own stash apply during recovery.
    return;
  }
  const top = tryGit(process.cwd(), ...globals, "rev-parse", "--show-toplevel");
  const dir = top && guardOf(top);
  const reg = dir && readRegistry(dir);
  const ctx = reg && load(reg, block);
  if (!reg || !ctx) return;
  const shared = ctx.others.length > 0;
  if (ctx.member.role !== "helper" && !(cmd === "stash" && shared)) return;
  const what = cmd === "checkout" ? "switch" : cmd;
  const refuse = (ctx.texts.guard_git_command || "rex-effort: {name} may not run git {command} while sharing {checkout}. No files or index entries were changed.")
    .replaceAll("{name}", () => ctx.member.name)
    .replaceAll("{command}", () => cmd)
    .replaceAll("{checkout}", () => reg.checkout);
  tell(reg, ctx, { refuse, what });
  process.exitCode = REFUSED;
}

export function guardMain(argv: string[]) {
  if (argv[0] === "git-command") return checkGitCommand(argv.slice(1), process.env.REX_BLOCK);
  const [hook = "", dir = "", ...args] = argv;
  try {
    const reg = readRegistry(dir);
    const ctx = reg && load(reg, process.env.REX_BLOCK);
    // A worktree made from a guarded main checkout starts with that checkout's guard: it is not this guard's to judge.
    const top = ctx && tryGit(process.cwd(), "rev-parse", "--show-toplevel");
    if (reg && ctx && (!top || sameDir(top, reg.checkout))) {
      const input = hook === "reference-transaction" ? readFileSync(0, "utf8") : "";
      const v = decide(hook, reg, ctx, args, input);
      tell(reg, ctx, v);
      if (v.refuse) process.exitCode = REFUSED;
    }
  } catch (e) {
    process.stderr.write("rex-effort guard (" + hook + "): could not check, Git goes ahead: " + (e as Error).message + "\n");
  }
}

if (import.meta.main) guardMain(process.argv.slice(2));
