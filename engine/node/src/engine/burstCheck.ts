import { resolve, isAbsolute } from "node:path";
import { realpathSync, statSync } from "node:fs";
import { burstNameProblem, type BurstLayout, type SkillCheck } from "../shared/effort.ts";
import { burstChecks, expand, kind, loadBurst, modelChoice, nextName, resolveProfile } from "./burst.ts";
import { burstFlagClash, planCheckout, type Audience } from "./checkoutPolicy.ts";
import { findBlock, loadState, projectBlocks, rawBlocks, sessionId, sessions, successor, type Bag } from "./core.ts";
import { jjOnly, topLevel } from "./gitinfo.ts";
import { noRemote, PR_CHECKS, roles } from "./model.ts";
import { withProjectResolution } from "./projectConfig.ts";
import { discoverable, selectSkills } from "./skills.ts";

const directory = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory();

interface BurstRunOptions {
  profile?: string;
  agent?: string;
  model?: string;
  level?: string;
  until?: string;
  shared?: boolean;
  skill?: string[];
  without_skill?: string[];
}

/** The accepted preflight options after the caller has parsed its input. */
export interface BurstCheckOptions extends BurstRunOptions {
  name?: string;
  repo?: string;
  dir?: string;
  in?: string;
  branch?: string;
  base?: string;
  fork?: boolean | string;
  replace?: string;
  move_to?: string;
  after?: string;
  from_orchestrator?: boolean;
  approved?: boolean;
  as?: "writer" | "helper";
  owns?: string[];
  /** Whose words a refusal is in: the app's dialog, or the CLI's flags (the default). Set by the caller, never the wire. */
  audience?: Audience;
}

type ReplacementRun = {
  profile?: string;
  run?: { agent?: string; model?: string; level?: string; until?: string; skills?: string[]; without?: string[] };
};

export function resolveBurstRun(c: Bag, a: BurstRunOptions, replacing: ReplacementRun | null, defaultProfile?: string) {
  const modelOverride = a.model ?? replacing?.run?.model;
  const levelOverride = a.level ?? replacing?.run?.level;
  const skillsExtra = a.skill?.length ? a.skill : replacing?.run?.skills ?? [];
  const skillsWithout = a.without_skill?.length ? a.without_skill : replacing?.run?.without ?? [];
  const p = resolveProfile(
    c,
    a.profile || replacing?.profile || defaultProfile,
    skillsExtra,
    { agent: a.agent ?? replacing?.run?.agent, model: modelOverride, effort: levelOverride, until: a.until ?? replacing?.run?.until, shared: a.shared },
    skillsWithout,
  );
  return { p, modelOverride, levelOverride, skillsExtra, skillsWithout };
}

/** The blocks of every Rex session but this effort's own, as a pinned checkout's other possible writers. */
export const otherBlocks = (cfg: Bag, sid: string) => () =>
  sessions().filter((s) => s.session_id !== sid).flatMap((s) => rawBlocks(s.session_id, cfg));
/** `--in CHECKOUT`: a checkout path, or the name of a block working in one. */
function checkoutNamed(spec: string, blocks: () => Bag[], cwd: string): string {
  const path = resolve(cwd, expand(spec));
  if (directory(path)) return path;
  const b = blocks().find((b) => b.name === spec || b.id === spec || (spec.length >= 6 && b.id.endsWith(spec)));
  if (!b?.cwd) throw Error("--in " + spec + ": no folder or block of that name");
  return topLevel(b.cwd) || b.cwd;
}
export function burstLocation(p: Bag, a: Bag, blocks: () => Bag[], cwd = process.cwd()) {
  if ([a.dir, a.repo, a.in].filter(Boolean).length > 1) throw Error("give one of --in, --dir or --repo");
  const path = a.in ? checkoutNamed(a.in, blocks, cwd) : expand(a.dir || a.repo || p.dir || "");
  const useDir = !!(a.in || a.dir || (!a.repo && (p.dir || p.place === "dir")));
  let source: string | null;
  if (a.from_orchestrator && !isAbsolute(path)) {
    const guidance = "Choose a Repo or Directory for this burst.";
    let cwd: string | undefined;
    try {
      cwd = blocks().find((b) => b.role === "orchestrator")?.cwd;
    } catch (error) {
      throw Error(guidance + " Could not read the orchestrator checkout: " + (error as Error).message);
    }
    if (!cwd || !isAbsolute(cwd) || !directory(cwd)) throw Error(guidance + " The orchestrator has no usable directory.");
    const checkout = topLevel(cwd);
    if (!checkout && !path && !useDir) throw Error(guidance + " The orchestrator is outside a Git checkout.");
    source = resolve(checkout || cwd, path);
  } else {
    source = path ? resolve(cwd, path) : a.check ? null : cwd;
  }
  if (source && !useDir && jjOnly(source))
    throw Error(a.audience === "app"
      ? source + " is a jj workspace with no Git checkout of its own. Choose Use another directory to work in it."
      : "Use --dir for an existing non-colocated jj workspace.");
  return { source, useDir };
}

/** Read the same replacement target for preview and launch. */
export function replacementTarget(
  blocks: Bag[], st: Bag, spec: string, moveTo?: string, caller = { block: process.env.REX_BLOCK || "", cwd: process.cwd() },
) {
  const old = findBlock(blocks.filter((b: Bag) => st.spawned[b.id] || b.role === "agent"), successor(st, spec));
  // Closing the block this command runs in would end the command before the successor exists.
  if (old.id === successor(st, caller.block))
    throw Error(old.name + " can't replace itself: this command runs in it. Ask the orchestrator to run burst --replace " + old.name + ".");
  const sp = st.spawned[old.id];
  if (!sp) throw Error(old.name + " was not started by burst: nothing to replace it from");
  const checkout = sp.dir || old.cwd;
  if (!checkout || !directory(checkout)) throw Error(old.name + ": its checkout " + (checkout || "?") + " is gone");
  const from = topLevel(checkout) || realpathSync(checkout);
  const target = moveTo ? checkoutNamed(moveTo, () => blocks, caller.cwd) : checkout;
  const to = topLevel(target) || realpathSync(target);
  if (moveTo && to === from) throw Error("The block already works in " + from);
  return {
    old, sp, checkout, from, target, to,
    profile: sp.profile || undefined,
    run: moveTo ? {
      agent: sp.agent, model: sp.model_source === "override" ? sp.model : undefined, level: sp.level,
      until: sp.until, skills: sp.skills_extra, without: sp.skills_without,
    } : undefined,
  };
}

/** Check a burst with live reads only. The caller owns argument parsing and presentation. */
export type BurstCheckSnapshot = { sid: string; raw: Bag };

export function burstCheck(cfg: Bag, a: BurstCheckOptions, snapshot?: BurstCheckSnapshot,
  caller = { block: process.env.REX_BLOCK || "", cwd: process.cwd() },
): Promise<SkillCheck> {
  return withProjectResolution(async () => {
    let raw: Bag[] | undefined, live: Bag[] | undefined, state: Bag | undefined, session = snapshot?.sid;
    const stateNow = () => state ??= loadState(cfg);
    const sidOf = () => session ??= sessionId(cfg.session);
    const rawNow = () => raw ??= snapshot ? projectBlocks(snapshot.raw, cfg) : rawBlocks(sidOf(), cfg);
    const blocksNow = () => live ??= roles(cfg, rawNow());
    const c = loadBurst(cfg, undefined, { initialize: false, readProjectBlocks: rawNow });
    const clash = burstFlagClash(a);
    if (clash) throw Error(clash);
    let replacing: ReturnType<typeof replacementTarget> | null = null;
    if (a.replace) {
      if (!cfg._path) throw Error("--replace needs an effort");
      const st = stateNow();
      replacing = replacementTarget(blocksNow(), st, a.replace, a.move_to, caller);
    }
    const { p, modelOverride } = resolveBurstRun(c, a, replacing);
    const fallback = cfg.agent_cmd || "claude";
    let after: string | undefined, takeover: string[] = [];
    if (a.after) {
      const { queueRows, resolveAfter, takenOver } = await import("./queue.ts");
      const st = stateNow();
      const blocks = blocksNow();
      const [id, name] = resolveAfter(st, blocks, a.after);
      after = blocks.find((b) => b.id === id)?.cwd ?? queueRows(st, blocks).find((row) => row.name === name)?.checkout
        ?? st.spawned[id]?.dir ?? st.archived[id]?.cwd;
      if (!after || !directory(after)) throw Error(name + " has no available checkout");
      after = topLevel(after) || after;
      // As the queue starts it: the block at the head of its queue hands the checkout over (queue.ts).
      takeover = takenOver(st, id);
    }
    const existing = after ?? replacing?.target;
    const { source: where, useDir } = existing
      ? { source: existing, useDir: true }
      : burstLocation(p, { ...a, check: true }, blocksNow, caller.cwd);
    const list = selectSkills(c, p, where, fallback);
    let layout: BurstLayout | null = null;
    // As the burst itself would: with no place named, the directory it is run from.
    const at = where ?? (a.from_orchestrator ? null : caller.cwd);
    if (at && cfg._path)
      try {
        const nameProblem = a.name ? burstNameProblem(a.name) : null;
        if (nameProblem) throw Error("'" + a.name + "': " + nameProblem);
        const st = stateNow(), blocks = blocksNow();
        const placement = replacing
          ? { ...a, dir: replacing.target, replaces: {
            id: replacing.old.id, shared: !!replacing.sp.shared, owns: a.move_to ? undefined : replacing.sp.owns,
          } }
          : after ? { ...a, dir: after, takeover } : a;
        const { useDir: _u, src: _s, owns: _o, ...plan } = planCheckout({
          c, p, a: placement, src: at, useDir, blocks, elsewhere: otherBlocks(cfg, sidOf()), spawned: st.spawned, state: st,
          name: a.name || nextName(structuredClone(st), blocks.map((b) => b.name)),
          worktrees: expand(c.worktrees), fetch: false, audience: a.audience,
        });
        layout = plan;
      } catch (e) {
        layout = { refused: null, error: (e as Error).message };
      }
    // The Start a burst dialog warns when the profile's finish needs a PR and the checkout has no GitHub origin.
    const source = layout?.checkout && directory(layout.checkout) ? layout.checkout : at;
    return {
      layout,
      pr_without_remote: burstChecks(c, p).some((k) => PR_CHECKS.includes(k)) && noRemote(source),
      agent: p.agent || fallback,
      kind: kind(c, p, fallback),
      ...modelChoice(c, p, modelOverride, fallback),
      checkout: where,
      skills: list,
      unavailable: list.filter((s) => !s.available).map((s) => s.name),
      discoverable: discoverable(c, p.agent || fallback, where, list),
    };
  });
}
