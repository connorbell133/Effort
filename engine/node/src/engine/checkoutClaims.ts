// Which checkouts belong to someone other than this effort: another effort's records name them, or a block of another
// Rex session works in them. An effort sees every worktree of a repository it works in, but its own records only name
// the ones it made. A checkout it did not make is never its orphan to remove while anyone else claims it.
import { relative } from "node:path";
import { expand, loadBurst } from "./burst.ts";
import { canonicalCheckoutPath } from "./checkoutRuntime.ts";
import { policyOf } from "./checkoutPolicy.ts";
import { configFiles, loadConfig, loadState, rawBlocks, sessions, type Bag } from "./core.ts";
import { queueOf } from "./queue.ts";

/** A checkout another effort's records name, and what names it. */
export interface Claim {
  path: string;
  effort: string;
  what: string;
  /** A pinned path claims the checkout it lies in, as any claim does, and also every checkout inside it. */
  covers?: boolean;
  /** A closed block that only worked there (no `dir`): history, which does not beat a closed burst that made the worktree. */
  closed?: boolean;
}

/**
 * How far this effort's records prove it made a checkout. made: a live record (a burst, fork or own checkout), so no
 * other effort's record counts. closed: a closed burst's record, so other efforts' live records and the closed bursts that
 * made the same path still win, their closed blocks that only worked there do not. none: any other effort's record wins.
 */
export type Proof = "made" | "closed" | "none";
export const proofOf = (r: Bag): Proof => (!r.by_effort || r.inferred ? "none" : r.closed ? "closed" : "made");
const counted = (claims: Claim[], proof: Proof) => (proof === "made" ? [] : proof === "closed" ? claims.filter((c) => !c.closed) : claims);

/** Another effort's claim on a checkout, or another Rex session's block working in it. */
export interface Elsewhere {
  effort: string;
  what: string;
}

/** Whether `cwd` is `dir` or a folder in it. */
export function within(dir: string, cwd: string): boolean {
  if (!cwd) return false;
  const rel = relative(dir, cwd);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !rel.startsWith("/"));
}

const canonical = (path: string) => {
  try {
    return canonicalCheckoutPath(path);
  } catch {
    return path;
  }
};

const effortName = (config: Bag) => String(config.name || config.session || "another effort");

/**
 * Every checkout the other efforts' records name: each one's own checkout, its bursts' folders (live and closed), its
 * forks, its shared checkouts and its pinned checkouts. Throws when another effort's records cannot be read: a
 * destructive command must not take an unreadable record for no claim.
 */
export function otherEffortClaims(cfg: Bag): Claim[] {
  const claims: Claim[] = [];
  for (const file of configFiles()) {
    const config = loadConfig(file);
    if (config.state === cfg.state) continue;
    let st: Bag;
    try {
      st = loadState(config);
    } catch (e) {
      throw Error(`could not read the records of effort ${effortName(config)}: ${(e as Error).message}`);
    }
    const effort = effortName(config);
    const add = (path: unknown, what: string, covers = false, closed = false) => {
      if (typeof path === "string" && path)
        claims.push({ path: canonical(expand(path)), effort, what, ...(covers ? { covers } : {}), ...(closed ? { closed } : {}) });
    };
    if (!st.own_checkout_abandoned) add(config.own_checkout?.path, "its own checkout");
    for (const sp of Object.values<Bag>(st.spawned ?? {})) add(sp.dir, "its burst " + (sp.name || "?"));
    for (const a of Object.values<Bag>(st.archived ?? {})) {
      // A closed burst that made its worktree still claims it against this effort's own closed records: when two efforts'
      // closed bursts both made the same path, neither can tell whose worktree is there now, so neither removes it.
      // A closed block that only worked there is history that never beats the burst that made it.
      if (a.dir) add(a.dir, "its closed burst " + (a.name || "?"));
      if (a.cwd && a.cwd !== a.dir) add(a.cwd, "its closed block " + (a.name || "?"), false, true);
    }
    for (const f of Object.values<Bag>(st.forks ?? {})) if (!f.removed && !f.abandoned) add(f.path, "its fork " + (f.name || "?"));
    for (const path of Object.keys(st.checkout_policy ?? {})) add(path, "its checkout policy");
    for (const { claim } of queueOf(st))
      if (claim?.running || claim?.dispatching) add(claim.resources?.checkout || st.spawned?.[claim.predecessor]?.dir, "a queue launch");
    try {
      for (const p of policyOf(loadBurst(config)).pinned) add(p, "its pinned checkouts", true);
    } catch (e) {
      throw Error(`could not read the burst settings of effort ${effortName(config)}: ${(e as Error).message}`);
    }
  }
  return claims;
}

/** The blocks of every Rex session but `sid`, each with the effort (or session) it belongs to. */
export function otherSessionBlocks(sid: string | null): Bag[] {
  const names = new Map<string, string>();
  for (const file of configFiles()) {
    try {
      const config = loadConfig(file);
      if (config.session) names.set(String(config.session), effortName(config));
    } catch {
      /* the session's label names it instead */
    }
  }
  const out: Bag[] = [];
  for (const s of sessions()) {
    if (s.session_id === sid) continue;
    const effort = names.get(s.label) ?? names.get(s.session_id) ?? "Rex session " + (s.label || s.session_id);
    for (const b of rawBlocks(s.session_id)) if (b.cwd) out.push({ ...b, cwd: canonical(b.cwd), effort });
  }
  return out;
}

/** Who else has a checkout: another effort's records, else a block of another Rex session in it. Null: nobody. */
export function elsewhereOf(path: string, claims: Claim[], blocks: Bag[]): Elsewhere | null {
  const top = canonical(path);
  const claim = claims.find((c) => within(top, c.path) || (c.covers && within(c.path, top)));
  if (claim) return { effort: claim.effort, what: claim.what };
  const b = blocks.find((b) => within(top, b.cwd));
  return b ? { effort: b.effort, what: (b.name || "a block") + " works in it" } : null;
}

/** Why a command of this effort must leave the checkout alone, in words, or null. */
export function elsewhereText(e: Elsewhere | null): string | null {
  return e ? `it belongs to ${e.effort.startsWith("Rex session") ? e.effort : "effort " + e.effort} (${e.what})` : null;
}

/**
 * Mark the checkouts this effort did not make that someone else has: never its orphan, and named as theirs. Reads the
 * other efforts' records only when such a checkout is listed, and the other Rex sessions only for an orphan candidate.
 * When they cannot be read, a candidate is not called an orphan: nothing proves it is this effort's to remove.
 */
export function markElsewhere(
  rows: Bag[],
  read: { claims: () => Claim[]; blocks: () => Bag[] },
): Bag[] {
  const foreign = rows.filter((r) => r.kind !== "main" && r.path !== r.main && proofOf(r) !== "made");
  if (!foreign.length && !rows.some((r) => r.orphan)) return rows;
  let claims: Claim[] | null = null,
    blocks: Bag[] | null | undefined; // undefined: not read yet; null: unreadable
  try {
    claims = read.claims();
  } catch {
    /* unknown */
  }
  for (const r of rows) {
    if (r.kind === "main" || r.path === r.main) continue;
    const proof = proofOf(r);
    if (proof !== "made" && claims) {
      const e = elsewhereOf(r.path, counted(claims, proof), []);
      if (e) {
        r.elsewhere = e;
        r.orphan = false;
        if (r.by_effort)
          Object.assign(r, { by_effort: false, made_by: null, base: null, base_commit: null, parent: null, inferred: undefined, closed: undefined });
      }
    } else if (proof !== "made" && r.by_effort && !claims) r.orphan = false; // only history says so, and nobody else's records could be read
    if (!r.orphan) continue;
    if (!claims) {
      r.orphan = false;
      continue;
    }
    if (blocks === undefined) {
      try {
        blocks = read.blocks();
      } catch {
        blocks = null;
      }
    }
    if (!blocks) {
      r.orphan = false;
      continue;
    }
    const e = elsewhereOf(r.path, [], blocks);
    if (e) {
      r.elsewhere = e;
      r.orphan = false;
    }
  }
  return rows;
}

/** Readers for what lies outside this effort. */
export interface ElsewhereReaders {
  claims: () => Claim[];
  blocks: () => Bag[];
}

/** The real readers: other efforts' records on disk, and every Rex session but this effort's own. */
export function elsewhereReaders(cfg: Bag): ElsewhereReaders {
  return {
    claims: () => otherEffortClaims(cfg),
    blocks: () => {
      const sid = loadState(cfg).closed ? null
        : sessions().find((s) => s.label === cfg.session || s.session_id === cfg.session)?.session_id ?? null;
      return otherSessionBlocks(sid);
    },
  };
}

/**
 * Why this effort must not remove a checkout, read fresh at the moment of removal: another Rex session's block works in
 * it, or another effort's records name it, as far as `proof` lets them (Proof). Null: nobody else has it.
 * Throws when either cannot be read, so a removal never proceeds on a guess.
 */
export function refusalElsewhere(path: string, readers: ElsewhereReaders, proof: Proof): string | null {
  let claims: Claim[], blocks: Bag[];
  try {
    claims = proof === "made" ? [] : counted(readers.claims(), proof);
    blocks = readers.blocks();
  } catch (e) {
    throw Error(`${path}: could not check whether another effort uses it (${(e as Error).message}). Nothing was changed`);
  }
  return elsewhereText(elsewhereOf(path, claims, blocks));
}
