import { commandTimeout, withCommandDeadline } from "./commandDeadline.ts";
import { CHECKOUT_BOOTSTRAP_TIMEOUT_MS } from "../shared/advancedWorkflow.ts";
// What a checkout needs to run: leased ports, service blocks, exclusive holds, and the bootstrap of a new worktree.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, globSync, lstatSync, mkdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  requireEffort,
  acquireLock,
  api,
  configFiles,
  findBlock,
  loadConfig,
  loadState,
  rawBlocks,
  record,
  rex,
  run,
  effortSessionId,
  stateDir,
  successor,
  updateState,
  type Bag,
} from "./core.ts";
import { checkoutOf } from "./gitinfo.ts";
import { folder } from "./model.ts";
import { dropInheritedGuard } from "./ownership.ts";
import type { CheckoutHold } from "../shared/engineProtocol.ts";

/** Resolve aliases to an existing checkout or the closest existing parent of a future worktree. */
export function canonicalCheckoutPath(path: string): string {
  let parent = resolve(path);
  const suffix: string[] = [];
  const followed = new Set<string>();
  for (;;) {
    try {
      return join(realpathSync(parent), ...suffix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // realpath cannot traverse a dangling link, but its future target is the checkout we must claim now.
      if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
        const directory = realpathSync(dirname(parent));
        const link = join(directory, basename(parent));
        if (followed.has(link)) throw Error("Checkout path contains a symbolic link cycle: " + path);
        followed.add(link);
        parent = resolve(directory, readlinkSync(link));
        continue;
      }
      suffix.unshift(basename(parent));
      parent = dirname(parent);
    }
  }
}

/** Claim an existing checkout root or a prospective worktree path across local efforts. */
export async function claimCheckout(path: string): Promise<() => void> {
  const canonical = canonicalCheckoutPath(path);
  const key = createHash("sha256").update(canonical).digest("hex");
  // Do not wait while holding an effort lock. The owner can still need that lock after bootstrap.
  const release = await acquireLock(join(stateDir, "checkout-locks", key + ".lock"), true);
  if (!release) throw Error("Another launch is preparing " + canonical + ". Retry once it finishes.");
  return release;
}

/**
 * Git scans existing worktree metadata while adding a checkout. Serialize adds in the same object store.
 * `add` makes `branch` at `commit` in a worktree at `path`, and throws when git fails. Git can fail after it made the
 * branch: then the branch goes again, so the same name can be retried. One that was there before, or moved, stays.
 */
export async function withGitWorktreeAdd(
  repo: string, { branch, commit, path }: { branch: string; commit: string; path: string }, add: () => void, signal?: AbortSignal,
): Promise<void> {
  const common = checkoutOf(repo)[1] ?? realpathSync(repo);
  const key = createHash("sha256").update(common).digest("hex");
  const release = (await acquireLock(join(stateDir, "worktree-add-locks", key + ".lock"), false, signal))!;
  try {
    signal?.throwIfAborted();
    const ref = "refs/heads/" + branch;
    // Looked up as `worktree add` does, so `Fix` counts as `fix` on a case-insensitive disk. Only a clear "no" (1) allows cleanup.
    const existed = spawnSync("git", ["-C", repo, "show-ref", "-q", "--verify", ref], commandTimeout()).status !== 1;
    try {
      add();
    } catch (error) {
      if (!existed) {
        try {
          // The failure may be the command deadline itself, so the cleanup has its own.
          withCommandDeadline(Date.now() + 10_000, () => {
            // A failed post-checkout hook leaves the finished worktree too.
            if (run("git", "-C", repo, "worktree", "list", "--porcelain").split("\n").includes("branch " + ref))
              run("git", "-C", repo, "worktree", "remove", "--force", path);
            run("git", "-C", repo, "update-ref", "-d", ref, commit);
          });
        } catch {
          /* Git made no branch, or keeps what it could not remove. */
        }
      }
      throw error;
    }
  } finally {
    release();
  }
}

export const portItem = (n: number) => "port:" + n;
const portOf = (item: string) => {
  const m = /^port:(\d+)$/.exec(item);
  return m ? Number(m[1]) : null;
};

/** A block named exactly by name, full id, or its last 6+ characters; never a partial name. */
export function exactBlock(blocks: Bag[], spec: string): Bag | null {
  const name = spec.toLowerCase();
  const hits = blocks.filter(
    (b) => b.name?.toLowerCase() === name || b.id === spec || (spec.length >= 6 && b.id.endsWith(spec)),
  );
  return hits.length === 1 ? hits[0]! : null;
}

/**
 * A word that is part of exactly one block's name but not all of it. `hold sample db:x` once found block sample-task;
 * now the caller would silently hold "sample", so it is refused instead.
 */
function partOfName(blocks: Bag[], word: string): Bag | null {
  const w = word.toLowerCase();
  const hits = blocks.filter((b) => b.name?.toLowerCase().includes(w));
  return hits.length === 1 && !exactBlock(blocks, word) ? hits[0]! : null;
}
function target(cmd: string, blocks: Bag[], words: string[], self: string | undefined, forBlock: string | undefined, min: number) {
  if (forBlock) return { spec: forBlock, items: words };
  if (words.length >= min && exactBlock(blocks, words[0]!)) return { spec: words[0]!, items: words.slice(1) };
  const near = words.length >= min ? partOfName(blocks, words[0]!) : null;
  if (near)
    throw Error(
      JSON.stringify(words[0]) + " is part of block " + near.name + "'s name: name the block exactly (rex-effort " + cmd +
        " " + near.name + " ...), or use --for BLOCK",
    );
  if (!self) throw Error("name the block (rex-effort " + cmd + " BLOCK ITEM...), or run it in an agent's block ($REX_BLOCK)");
  return { spec: self, items: words };
}
/** `hold [BLOCK] ITEM...`: the first word is the block when it names one and items follow; else the caller holds. */
export const holdTarget = (blocks: Bag[], words: string[], self: string | undefined, forBlock?: string) =>
  target("hold", blocks, words, self, forBlock, 2);
/** `release [BLOCK] [ITEM...]`: the first word is the block when it names one; else the caller's holds. */
export const releaseTarget = (blocks: Bag[], words: string[], self: string | undefined, forBlock?: string) =>
  target("release", blocks, words, self, forBlock, 1);

/** Who else, among the live blocks, holds an item or (for port:N) listens on that port. */
export function holderOf(blocks: Bag[], holds: Bag, self: string, item: string): Bag | null {
  const port = portOf(item);
  return (
    blocks.find(
      (b) =>
        b.id !== self &&
        ((holds[b.id] || []).includes(item) || (port !== null && (b.ports || []).includes(port))),
    ) ?? null
  );
}

/** The items another live block already holds, as "item (held by NAME)". */
export function conflicts(blocks: Bag[], holds: Bag, self: string, items: string[]): string[] {
  return items.flatMap((item) => {
    const other = holderOf(blocks, holds, self, item);
    return other ? [item + " (held by " + other.name + ")"] : [];
  });
}

/** Add items to a block's holds, all or none: refused while another live block holds one of them. */
export function claim(holds: Bag, blocks: Bag[], self: string, items: string[]): string[] {
  const taken = conflicts(blocks, holds, self, items);
  if (taken.length) throw new HeldError(taken);
  return (holds[self] = [...new Set([...(holds[self] || []), ...items])]);
}
export class HeldError extends Error {
  taken: string[];
  constructor(taken: string[]) {
    super("already held: " + taken.join(", ") + ". Holds are exclusive: release them there, or hold --wait");
    this.taken = taken;
  }
}

/**
 * Claim items for a block. With wait, poll until they are free (another block releases them, is retired or goes).
 * `live` reads the blocks again on every try, so a block that is gone no longer holds anything.
 */
export async function hold(cfg: Bag, live: () => Bag[], self: string, items: string[], wait = false, every = 2000) {
  let said = "";
  for (;;) {
    const blocks = live();
    try {
      return updateState(cfg, (s) => claim(s.holds, blocks, self, items));
    } catch (e) {
      if (!(e instanceof HeldError) || !wait) throw e;
      const line = "waiting: " + e.taken.join(", ");
      if (line !== said) console.error((said = line));
      await delay(every);
    }
  }
}

export function holdsIn(cfg: Bag): CheckoutHold[] {
  const blocks = rawBlocks(effortSessionId(cfg), cfg);
  const { holds } = loadState(cfg);
  return blocks.flatMap((b) => {
    const items = [...b.ports.map((n: number) => ":" + n), ...(holds[b.id] ?? [])];
    return items.length ? [{ block: b.name, items }] : [];
  });
}

export function holdLines(rows: CheckoutHold[]): string {
  return rows.map(({ block, items }) => block.padEnd(22) + " " + items.join(" ")).join("\n") || "nothing held";
}

export async function changeHold(
  cfg: Bag, cmd: "hold" | "release", words: string[], forBlock?: string, caller?: string, wait?: boolean,
): Promise<CheckoutHold> {
  const sid = effortSessionId(cfg);
  const blocks = rawBlocks(sid, cfg);
  const st = loadState(cfg);
  const target = (cmd === "hold" ? holdTarget : releaseTarget)(blocks, words, caller, forBlock);
  const b = findBlock(blocks, successor(st, target.spec));
  const items = cmd === "hold"
    ? await hold(cfg, () => (wait ? rawBlocks(sid, cfg) : blocks), b.id, target.items, wait)
    : updateState(cfg, (s) => {
        const old: string[] = s.holds[b.id] ?? [];
        const left = old.filter((k) => target.items.length && !target.items.includes(k));
        if (left.length) s.holds[b.id] = left;
        else delete s.holds[b.id];
        return left;
      });
  return { block: b.name, items };
}

export const holdMessage = ({ block, items }: CheckoutHold): string =>
  block + " holds " + (items.join(" ") || "nothing declared");

/** Ports other efforts on this machine have leased, so two efforts never hand out the same one. */
function leasedElsewhere(cfg: Bag): Set<number> {
  const out = new Set<number>();
  for (const path of configFiles()) {
    try {
      const other = loadConfig(path);
      if (other.state === cfg.state) continue;
      const st = loadState(other);
      if (st.closed) continue;
      for (const items of Object.values<string[]>(st.holds))
        for (const item of items) {
          const n = portOf(item);
          if (n !== null) out.add(n);
        }
    } catch {
      /* An unreadable effort leases nothing. */
    }
  }
  return out;
}

/** Whether nothing on this machine listens on a TCP port. A server on one address does not stop a listen on another, so each is tried. */
export async function bindable(port: number): Promise<boolean> {
  for (const host of ["127.0.0.1", "::1", "0.0.0.0", undefined]) {
    const ok = await new Promise<boolean>((done) => {
      const server = createServer();
      // A host without IPv6 has no ::1: nothing can listen there.
      server.once("error", (e: NodeJS.ErrnoException) => done(e.code === "EADDRNOTAVAIL" || e.code === "EAFNOSUPPORT"));
      server.listen({ port, host, exclusive: true }, () => server.close(() => done(true)));
    });
    if (!ok) return false;
  }
  return true;
}

/** The ports in a range, in order, that no block listens on or holds and no other effort has leased. */
export function candidates(range: [number, number], blocks: Bag[], holds: Bag, elsewhere: Set<number>): number[] {
  const [lo, hi] = range;
  if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 1 || hi > 65535 || lo > hi)
    throw Error("port_range: expected [FIRST, LAST] between 1 and 65535");
  const taken = new Set(elsewhere);
  for (const b of blocks) for (const p of b.ports || []) taken.add(p);
  for (const items of Object.values<string[]>(holds))
    for (const item of items) {
      const n = portOf(item);
      if (n !== null) taken.add(n);
    }
  const out: number[] = [];
  for (let p = lo; p <= hi; p++) if (!taken.has(p)) out.push(p);
  return out;
}

/** Lease a free port to a block: recorded as its hold port:N, released when the block is retired. */
export async function leasePort(cfg: Bag, blocks: Bag[], self: string, probe = bindable, signal?: AbortSignal): Promise<number> {
  const range = cfg.port_range as [number, number];
  // One lease at a time on this machine: another effort's lease is read and this one written under the same lock.
  const release = (await acquireLock(join(stateDir, "ports.lock"), false, signal))!;
  try {
    const elsewhere = leasedElsewhere(cfg);
    for (const port of candidates(range, blocks, loadState(cfg).holds, elsewhere)) {
      if (!(await probe(port))) continue;
      try {
        updateState(cfg, (s) => {
          // Any record of the port, a placeholder's included, means another caller took it meanwhile.
          if (Object.values<string[]>(s.holds).some((items) => items.includes(portItem(port))))
            throw new HeldError([portItem(port)]);
          claim(s.holds, blocks, self, [portItem(port)]);
        });
        return port;
      } catch (e) {
        if (!(e instanceof HeldError)) throw e; // taken meanwhile: try the next one
      }
    }
    throw Error("no free port in port_range " + range.join("-"));
  } finally {
    release();
  }
}

/** `service start NAME -- CMD`: a block in the caller's checkout running CMD with a leased port in PORT. */
export async function startService(cfg: Bag, name: string, words: string[], cwd = process.cwd(), callerBlock = process.env.REX_BLOCK ?? null, signal?: AbortSignal) {
  requireEffort(cfg);
  if (!words.length) throw Error("usage: rex-effort service start NAME -- CMD");
  if (name.includes("/")) throw Error("a block name can't contain '/' (it is the folder separator)");
  // The lock bursts check their name under, so two starts of one name never both pass the check.
  const release = (await acquireLock(cfg.state + ".burst.lock", false, signal))!;
  try {
    return await startLocked(cfg, name, words, cwd, callerBlock, signal);
  } finally {
    release();
  }
}
async function startLocked(cfg: Bag, name: string, words: string[], cwd: string, callerBlock: string | null, signal?: AbortSignal) {
  const sid = effortSessionId(cfg),
    blocks = rawBlocks(sid, cfg);
  if (blocks.some((b) => b.name === name)) throw Error("a block named " + name + " already exists");
  const st = loadState(cfg),
    caller = callerBlock ? successor(st, callerBlock) : "";
  // CMD is one shell line: the words the caller's shell split are joined with spaces again.
  const cmd = words.join(" ");
  // The port is leased under a placeholder first, so no other caller takes it before the block exists.
  const placeholder = "service:" + name;
  const port = await leasePort(cfg, blocks, placeholder, undefined, signal);
  let bid = "";
  try {
    const made = JSON.parse(
      rex(
        "window", "new", name, "-s", sid, "-c", cwd, "--focus=false", "--json", "--",
        "/usr/bin/env", "PORT=" + port, "REX_EFFORT_PORT=" + port, "sh", "-c", cmd,
      ),
    );
    bid = made.block_ids[0];
    const fold = folder(cfg, { name, cwd, app: "", proc: "service", wlabel: null });
    api(sid, "session.set_block_label", { block_id: bid, label: fold + "/" + name });
    if (cfg.auto_detach !== false) api(sid, "session.detach_block", { block_id: bid });
    const saved = {
      name,
      service: cmd,
      port,
      cwd,
      task: "service: " + cmd,
      parent: caller && caller !== bid ? caller : null,
      at: new Date().toISOString(),
    };
    updateState(cfg, (s) => {
      s.holds[bid] = [...(s.holds[bid] || []), portItem(port)];
      delete s.holds[placeholder];
      s.spawned[bid] = saved;
    });
    record(cfg, "service", { block: bid, name, port, cmd, cwd });
    return { block: bid, name, port, label: fold + "/" + name, cwd, cmd };
  } catch (e) {
    if (bid) rex("block", "close", "-s", sid, bid);
    updateState(cfg, (s) => void delete s.holds[placeholder]);
    throw e;
  }
}

export interface Bootstrap {
  copy?: string[];
  setup?: string;
}
export interface BootstrapResult {
  source: string;
  copied: string[];
  setup: string | null;
  passed: boolean | null;
  code: number | null;
  tail: string;
}

/** A bootstrap pattern names files inside the checkout: relative, without "..". */
export function safePattern(p: unknown): p is string {
  return typeof p === "string" && !!p.trim() && !isAbsolute(p) && !normalize(p).split("/").includes("..");
}

/** Run setup under sh in a process group of its own, so a timeout or `stop` ends everything it started. */
function runSetup(setup: string, cwd: string, timeout: number, stop?: AbortSignal) {
  return new Promise<{ code: number | null; out: string; error: string }>((done) => {
    if (stop?.aborted) return done({ code: null, out: "", error: "interrupted" });
    const child = spawn("sh", ["-c", setup], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "",
      error = "";
    const kill = (why: string) => {
      error ||= why;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        /* It already ended. */
      }
    };
    const timer = setTimeout(() => kill("timed out after " + timeout / 1000 + " s"), timeout);
    const abort = () => kill("interrupted");
    stop?.addEventListener("abort", abort, { once: true });
    const end = (code: number | null) => {
      clearTimeout(timer);
      stop?.removeEventListener("abort", abort);
      done({ code, out, error });
    };
    for (const pipe of [child.stdout, child.stderr]) pipe.on("data", (d) => (out = (out + d).slice(-65536)));
    child.on("error", (e) => ((error ||= e.message), end(null)));
    child.on("close", end);
  });
}

/**
 * Bring a new checkout to where it runs: copy the files matching `copy` (ignored files such as .env, as globs
 * relative to the checkout it was made from) that the new one lacks, then run `setup` in it. Every code path
 * that makes a checkout (burst --repo, fork) calls this one function.
 */
export async function bootstrapCheckout(
  source: string,
  dest: string,
  settings: Bootstrap | null | undefined,
  timeout = CHECKOUT_BOOTSTRAP_TIMEOUT_MS,
  stop?: AbortSignal,
): Promise<BootstrapResult | null> {
  // Project settings are a file a person can edit by hand: anything but a list of patterns and a command is nothing.
  const patterns = Array.isArray(settings?.copy) ? settings.copy.filter(safePattern) : [];
  const setup = typeof settings?.setup === "string" && settings.setup.trim() ? settings.setup : "";
  if (!patterns.length && !setup) return null;
  const copied: string[] = [];
  const skip = (p: string) => ["node_modules", ".git", ".jj"].includes(basename(p));
  for (const pattern of patterns) {
    for (const rel of globSync(pattern, { cwd: source, exclude: skip }).sort()) {
      const to = join(dest, rel);
      // A folder the checkout already has (its tracked files) still gets the files it lacks; cpSync keeps the rest.
      if (!safePattern(rel) || (existsSync(to) && !statSync(to).isDirectory())) continue;
      mkdirSync(dirname(to), { recursive: true });
      cpSync(join(source, rel), to, { recursive: true, errorOnExist: false, force: false, verbatimSymlinks: true });
      copied.push(rel);
    }
  }
  let passed: boolean | null = null,
    code: number | null = null,
    tail = "";
  if (setup) {
    const p = await runSetup(setup, dest, timeout, stop);
    if (stop?.aborted) throw Error("interrupted");
    code = p.code;
    passed = !p.error && p.code === 0;
    tail = (p.out.trimEnd() + (p.error ? "\n" + p.error : "")).split("\n").slice(-15).join("\n");
  }
  return { source, copied, setup: setup || null, passed, code, tail };
}

/** End setup and finish checkout cleanup before honoring a process signal. */
export async function withCheckoutSignals<T>(work: (signal: AbortSignal) => Promise<T>, cancel?: AbortSignal): Promise<T> {
  const stop = new AbortController();
  let signal: NodeJS.Signals | undefined;
  const onSignal = (s: NodeJS.Signals) => ((signal = s), stop.abort());
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const s of signals) process.once(s, onSignal);
  try {
    return await work(cancel ? AbortSignal.any([stop.signal, cancel]) : stop.signal);
  } finally {
    for (const s of signals) process.off(s, onSignal);
    if (signal) process.kill(process.pid, signal); // now end as the signal asked
  }
}

/**
 * Bootstrap a worktree `git worktree add` has just made on `branch` at `baseCommit`. When the bootstrap itself
 * fails (a file it can't copy) or the burst is killed, nothing else has touched the worktree yet: it and its branch are removed, so a
 * failed burst leaves no orphan. `pristine` is the worktree's status after the bootstrap, for later cleanup.
 */
export async function bootstrapNewWorktree(
  main: string, source: string, path: string, branch: string, baseCommit: string, settings: Bootstrap | null | undefined,
  cancel?: AbortSignal,
) {
  dropInheritedGuard(path);
  return withCheckoutSignals(async (signal) => {
    try {
      signal.throwIfAborted();
      const boot = await bootstrapCheckout(source, path, settings, undefined, signal);
      signal.throwIfAborted();
      return { boot, pristine: boot ? run("git", "-C", path, "status", "--porcelain", "--ignored") : "" };
    } catch (e) {
      try {
        const cleanup = () => {
          run("git", "-C", main, "worktree", "remove", "--force", path);
          run("git", "-C", main, "update-ref", "-d", "refs/heads/" + branch, baseCommit);
        };
        if (cancel) withCommandDeadline(Date.now() + 10_000, cleanup);
        else cleanup();
      } catch {
        /* Git keeps what it could not remove. */
      }
      throw Error("checkout bootstrap failed: " + (e instanceof Error ? e.message : String(e)));
    }
  }, cancel);
}

/** What an agent is told about its new checkout's bootstrap (texts.bootstrap_*): what was copied, how setup went. */
export function bootstrapNotes(texts: Bag, boot: BootstrapResult | null | undefined): string[] {
  if (!boot) return [];
  const fill = (text: string, values: Bag) => Object.entries(values).reduce((s, [k, v]) => s.replaceAll("{" + k + "}", () => String(v)), text);
  const values = { source: boot.source, files: boot.copied.join(", ") || "nothing", setup: boot.setup || "", code: boot.code ?? "none", tail: boot.tail };
  const out: string[] = [];
  if (boot.copied.length) out.push(fill(texts.bootstrap_copied, values));
  if (boot.setup) out.push(fill(boot.passed ? texts.bootstrap_passed : texts.bootstrap_failed, values));
  return out;
}

/** One line for a person: what the bootstrap copied and whether setup passed. */
export function bootstrapLine(r: BootstrapResult): string {
  const parts = [];
  if (r.copied.length) parts.push("copied " + r.copied.join(", ") + " from " + r.source);
  else parts.push("copied nothing from " + r.source);
  if (r.setup) parts.push("setup `" + r.setup + "` " + (r.passed ? "passed" : "failed (exit " + (r.code ?? "none") + ")"));
  return "bootstrap: " + parts.join("; ");
}
