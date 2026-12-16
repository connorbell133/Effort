import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readlinkSync, type BigIntStats } from "node:fs";
import { join } from "node:path";
import type { UpkeepOutcome, UpkeepPreview, UpkeepResult, UpkeepSelection } from "../shared/upkeep.ts";
import { checkoutOf, branch } from "./gitinfo.ts";
import { run } from "./core.ts";

export function upkeepFingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
}

export class StaleUpkeep extends Error {}
export const upkeepMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** Porcelain v2 reports an unborn symbolic branch as "(initial)". */
export function observedGitHead(path: string): string {
  const head = run("git", "--no-optional-locks", "-C", path, "status", "--porcelain=v2", "--branch", "--untracked-files=no")
    .match(/^# branch\.oid (\S+)$/m)?.[1];
  if (!head) throw new StaleUpkeep("its checkout HEAD could not be read");
  return head;
}

/** Capture both Git identity and files Git might remove without warning. Track file metadata rather than reading secrets. */
export function gitCleanupState(path: string) {
  const [top, common] = checkoutOf(path);
  if (top !== path || !common) throw new StaleUpkeep("its checkout identity changed");
  const git = (...args: string[]) => run("git", "--no-optional-locks", "-C", path, ...args);
  const gitDir = git("rev-parse", "--absolute-git-dir").trim();
  // Cleanup requires a commit before it can remove or update a checkout.
  const head = git("rev-parse", "--verify", "HEAD").trim();
  if (!head) throw new StaleUpkeep("its checkout HEAD could not be read");
  const dirty = git("status", "--porcelain", "-z", "--untracked-files=all");
  const ignored = git("status", "--porcelain", "-z", "--ignored").split("\0")
    .filter(item => item.startsWith("!! ")).map(item => item.slice(3));
  // Git reports ignored directories as one row. Detect changes beneath those directories too.
  const identity = [path, common, gitDir, fileIdentity(lstatSync(path, { bigint: true }), false),
    fileIdentity(lstatSync(gitDir, { bigint: true }), false), branch(path), head, dirty,
    cleanupFiles(path, [...ignored, ...dirty.split("\0").filter(item => /^.{2} /.test(item)).map(item => item.slice(3))])];
  return { head, dirty, ignored, fingerprint: upkeepFingerprint(identity) };
}

/** Fingerprint file identity and changes without following symlinks or reading file contents. */
export function cleanupFiles(path: string, entries = readdirSync(path).filter(name => name !== ".jj")): string {
  const digest = createHash("sha256");
  const visit = (entry: string) => {
    const file = join(path, entry);
    const info = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    digest.update(JSON.stringify([entry, info ? fileIdentity(info) : null]));
    if (info?.isSymbolicLink()) digest.update(JSON.stringify(readlinkSync(file)));
    if (info?.isDirectory()) for (const child of readdirSync(file).sort()) visit(join(entry, child));
  };
  for (const entry of entries.toSorted()) visit(entry.replace(/\/$/, ""));
  return digest.digest("hex");
}

function fileIdentity(info: BigIntStats, withTimes = true): string[] {
  return [String(info.dev), String(info.ino), String(info.mode),
    ...(withTimes ? [String(info.ctimeNs), String(info.mtimeNs), String(info.size)] : [])];
}

export class UpkeepPlan {
  readonly preview: UpkeepPreview = { lines: [], resources: [] };
  readonly result: UpkeepResult = { lines: [], resources: [] };
  session: string | null = null;
  actor?: string | null;
  private readonly remaining: Map<string, string>;
  private readonly scope: string;
  private readonly expected?: UpkeepSelection[];
  readonly signal?: AbortSignal;

  constructor(scope: string, expected?: UpkeepSelection[], signal?: AbortSignal) {
    this.scope = scope;
    this.expected = expected;
    this.signal = signal;
    this.remaining = new Map(expected?.map(item => [item.id, item.fingerprint]));
  }

  get attribution(): { by?: string | null } { return this.actor === undefined ? {} : { by: this.actor }; }
  /** The fingerprint `offer` gives `key` with this identity. */
  fingerprintOf(key: string, identity: unknown): string {
    return upkeepFingerprint([this.scope, this.session, key, identity]);
  }

  /** The fingerprint the person confirmed for `key`, while it is still to be offered. */
  confirmed(key: string): string | undefined {
    return this.remaining.get(upkeepFingerprint([this.scope, key]));
  }

  get dry(): boolean { return this.expected === undefined; }
  get lines(): string[] { return this.dry ? this.preview.lines : this.result.lines; }

  async offer(
    key: string, label: string, identity: unknown, line: string | null, apply: () => string | string[] | null | Promise<string | string[] | null>,
    skipKey?: string,
  ): Promise<boolean> {
    this.signal?.throwIfAborted();
    const id = upkeepFingerprint([this.scope, key]);
    const fingerprint = this.fingerprintOf(key, identity);
    if (this.dry) {
      this.preview.resources.push({ id, fingerprint, label, ...(skipKey ? { skipKey } : {}) });
      if (line) this.lines.push(line);
      return true;
    }
    const expected = this.remaining.get(id);
    this.remaining.delete(id);
    if (expected !== fingerprint) {
      const reason = expected === undefined ? "it was outside the confirmed preview" : "it changed since the preview";
      this.report(id, label, "stale", reason);
      return false;
    }
    try {
      const done = await apply();
      if (done) this.lines.push(...(Array.isArray(done) ? done : [done]));
      this.report(id, label, "applied");
      return true;
    } catch (error) {
      this.report(id, label, error instanceof StaleUpkeep ? "stale" : "failed", upkeepMessage(error));
      return false;
    }
  }

  keep(key: string, label: string, reason: string, line = `kept ${label}: ${reason}`) {
    const id = upkeepFingerprint([this.scope, key]);
    const owed = this.remaining.delete(id);
    this.lines.push(line);
    if (!this.dry) this.result.resources.push({ id, label, status: owed ? "stale" : "kept", reason });
  }

  finish(): UpkeepResult {
    for (const id of this.remaining.keys())
      this.report(id, "previewed resource", "stale", "it is no longer eligible or present");
    this.remaining.clear();
    return this.result;
  }

  private report(id: string, label: string, status: UpkeepOutcome["status"], reason?: string) {
    this.result.resources.push({ id, label, status, ...(reason ? { reason } : {}) });
    if (reason) this.lines.push(`kept ${label}: ${reason}`);
  }
}
