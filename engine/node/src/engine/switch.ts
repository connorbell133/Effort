import { randomUUID } from "node:crypto";
import { worded } from "./audience.ts";
import { join, dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  acquireLock,
  codexHooksPrompt,
  api,
  findBlock,
  loadState,
  putTranscript,
  rawBlocks,
  record,
  recordRollouts,
  rex,
  root,
  successor,
  updateState,
  workLockPath,
  type Bag,
} from "./core.ts";
import { bundle, command, fill, kind, loadBurst, modelChoice, resolveProfile } from "./burst.ts";
import { discoverable, omit, recorded, relaunchSkills, requireAvailable, selectSkills, type Skill } from "./skills.ts";
import { branch } from "./gitinfo.ts";
import { collect, handoffText, roles } from "./model.ts";
import { serverStart, interruptThread, threadHold } from "./codex.ts";
import { replace, running, supervisorCommand } from "./supervisor.ts";
import { withCommandDeadline } from "./commandDeadline.ts";
import { recordSentFor } from "../adapters/sentLedger.ts";
import { dialogStep, unmatchedPicker } from "./startupDialogs.ts";
import type { SwitchResult } from "../shared/advancedWorkflow.ts";

const harnessOf = (b: Bag) => (b.app || "").toLowerCase().replace(/^claude.*/, "claude") || null;
function idle(b: Bag, interrupt: boolean) {
  if (b.state === "working" && !interrupt)
    throw Error(worded({
      cli: b.name + " is working; pass --interrupt to switch",
      app: b.name + " is working. Switch once it has finished its turn.",
    }));
}
function call(sid: string, bid: string, method: string, args: Bag = {}) {
  try {
    return JSON.parse(rex("block", "call", "-s", sid, "-b", bid, method, JSON.stringify(args)));
  } catch {
    return {};
  }
}
/** What `settle` saw: whether the harness is still running, its last screen, and a startup dialog left for the person. */
export interface Settled {
  started: boolean;
  screen: string;
  /** Why a known startup dialog was left unanswered (`startupDialogs.dialogStep`), or null. */
  waiting: string | null;
}
/**
 * Waits for a new harness to start, answering its known startup dialogs (`dialogs`, `{screen text: key}`) one at a time,
 * each after it is seen on screen: a picker's cursor is moved onto the named row and seen there before its key goes
 * (EFT-312). Done after three quiet seconds, or ten in all.
 */
export async function settle(sid: string, bid: string, dialogs: Bag, signal?: AbortSignal): Promise<Settled> {
  const answered = new Set<string>(),
    moves = new Map<string, number>();
  let quiet = 0,
    screen = "",
    waiting: string | null = null;
  for (let i = 0; i < 10; i++) {
    await sleep(1000, undefined, { signal });
    const alive = !!Object.keys(call(sid, bid, "process")).length && (await running(bid));
    // The last screen is what a harness that quit at once printed: keep it for the error.
    screen = call(sid, bid, "format", { scrollback: false }).content || screen;
    if (!alive) return { started: false, screen, waiting };
    waiting = null;
    // One dialog a look: a key changes the screen, so the next one is judged on the screen it leaves.
    const text = Object.keys(dialogs).find((s) => !answered.has(s) && screen.includes(s));
    if (text === undefined) {
      // A picker no dialog names is a question too: left for the person, never taken for a quiet start. Codex's hooks
      // review has its own ask, with its choices (codexHooksPrompt).
      if (!codexHooksPrompt(screen)) waiting = unmatchedPicker(screen);
      if (++quiet === 3) break;
      continue;
    }
    quiet = 0;
    const step = dialogStep(screen, text, String(dialogs[text]));
    const moved = moves.get(text) ?? 0;
    if ("leave" in step) waiting = step.leave;
    // A cursor that does not reach the row after two tries is not where this picker's rows say it is.
    else if (!step.answered && moved >= 2) waiting = `the cursor did not reach "${text}"`;
    else {
      rex("send-key", "-s", sid, "-b", bid, ...step.press);
      if (step.answered) answered.add(text);
      else moves.set(text, moved + 1);
    }
  }
  return { started: true, screen, waiting };
}
/** The last lines a block's screen showed, to put in an error. */
export function screenTail(screen: string, lines = 8): string {
  return screen
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())
    .slice(-lines)
    .map((l) => "  | " + l)
    .join("\n");
}
export function move(st: Bag, old: string, next: string) {
  st.predecessors[next] = old;
  if (st.project_lead?.block === old) st.project_lead.block = next;
  for (const key of ["spawned", "holds", "waited", "nudged", "answered", "done_seen", "verdicts"]) {
    if (Object.hasOwn(st[key], old)) {
      st[key][next] = st[key][old];
      delete st[key][old];
    }
  }
  for (const k of ["DONE", "ASK"]) {
    const key = k + ":" + old;
    if (Object.hasOwn(st.pushed, key)) {
      st.pushed[k + ":" + next] = st.pushed[key];
      delete st.pushed[key];
    }
  }
  for (const sp of Object.values<Bag>(st.spawned)) if (sp.parent === old) sp.parent = next;
}

/**
 * What block `b` would run on harness `agent`: its profile with this switch's overrides, and the skills it was
 * launched with (kept even when the profile changed since), judged for the new harness. A block started before
 * rex-effort recorded its skills gets its profile's current skills, and says so (`from: "profile"`).
 */
export function selection(cfg: Bag, c: Bag, b: Bag, agent: string, model?: string, level?: string, without: string[] = []) {
  if (!Object.hasOwn(c.agents, agent)) throw Error("unknown harness '" + agent + "'");
  const sp = b.spawn || {},
    path = sp.dir || b.cwd,
    flags = { agent, model, effort: level };
  const p: Bag = sp.profile ? resolveProfile(c, sp.profile, [], flags) : { ...flags, skills: [] },
    k = kind(c, p);
  if (!k) throw Error("unknown harness '" + agent + "'");
  const from: "launch" | "profile" | "none" = Array.isArray(sp.skills) ? "launch" : sp.profile && p.skills.length ? "profile" : "none";
  // Omitted before anything is looked up: a recorded skill that is gone can still be left out.
  const list: Skill[] =
    from === "launch" ? relaunchSkills(c, omit(sp.skills, without), p, path) : omit(selectSkills(c, p, path), without);
  // Without a record, a name two folders answer to could be either: never guess which one it was launched with.
  const unsure = from === "profile" ? list.find((s) => s.others.length) : undefined;
  if (unsure)
    throw Error(
      `${b.name} has no record of which '${unsure.name}' it was launched with: ${[unsure.path, ...unsure.others].join(" or ")}. ` +
        `Leave it out (--without-skill ${unsure.name}) or keep one folder with that name.`,
    );
  return { p, kind: k, path, skills: list, from, ...modelChoice(c, p, model), discoverable: discoverable(c, agent, path, list) };
}

async function prepare(
  cfg: Bag,
  b: Bag,
  c: Bag,
  agent: string,
  chosen: ReturnType<typeof selection>,
  token: string,
  snapshot: Bag,
) {
  const sp = b.spawn || {},
    { p, kind: k, path } = chosen;
  const state = dirname(cfg.state),
    h = c.agents[agent];
  let first: string;
  if (b.role === "orchestrator" || cfg.orchestrator === b.name) {
    await handoffText(cfg, snapshot);
    first = fill(c.texts.switch_orchestrator, {
      session: cfg.session,
      checkout: path,
      handoff: join(state, "handoff.md"),
      skills: join(root, "skills"),
    }) + "\n\n" + (cfg.project_lead ? fill(c.texts.project_lead, { project: cfg.project?.root, checkout: path }) : c.texts.orchestrator);
  } else {
    first = fill(c.texts.switch_agent, {
      role: b.role,
      name: b.name,
      session: cfg.session,
      checkout: path,
      brief: sp.brief || "-",
      report: sp.report || "-",
      branch: sp.branch || branch(path) || "-",
      prs: b.prs.map((pr: Bag) => pr.url).join(", ") || "-",
    });
  }
  const found = chosen.skills.map((s) => [s.name, s.path] as const);
  const packageDir = found.length && h.skills ? bundle(found, join(state, "skills", token)) : undefined;
  if (found.length && !packageDir)
    first += "\n\n" + fill(c.texts.skills_listed, { skills: found.map(([, d]) => join(d, "SKILL.md")).join("\n") });
  if (k === "claude" && h.plugin && !p.plugin) p.plugin = root;
  // The new harness's chat shows this as Effort's handoff, not the person's (EFT-68).
  recordSentFor(cfg.state, b.id, first, { kind: "effort", purpose: "handoff" });
  const [thread, argv] = await serverStart(c, p, "claude", path, first, command(c, p, first, "claude", packageDir));
  if (k === "codex" && !thread)
    throw Error("Codex could not start a thread on its daemon; the current agent is still running");
  return { kind: k, model: chosen.model, thread, path, argv: ["env", "REX_EFFORT_GENERATION=" + token, ...argv], hold: thread && threadHold(h, thread.session_id) };
}

/** `switch --check`: what the switch would run with, and which skills the new harness cannot use. Changes nothing. */
export function switchCheck(cfg: Bag, sid: string, spec: string, agent: string, model?: string, level?: string, without: string[] = [], exact = false) {
  const st = loadState(cfg),
    c = loadBurst(cfg);
  const old = switchTarget(cfg, sid, st, spec, exact);
  const { p: _, ...out } = selection(cfg, c, { ...old, spawn: st.spawned[old.id] || {} }, agent, model, level, without);
  return { agent, ...out, unavailable: out.skills.filter((s) => !s.available).map((s) => s.name) };
}

function switchTarget(cfg: Bag, sid: string, st: Bag, spec: string, exact: boolean): Bag {
  const blocks = roles(cfg, rawBlocks(sid, cfg));
  if (!exact) return findBlock(blocks, successor(st, spec));
  const block = blocks.find((b) => b.id === spec);
  if (!block || !["agent", "orchestrator", "recorder"].includes(block.role))
    throw Error("switch: no live agent with this id in this effort");
  return block;
}

export async function switchHarness(
  cfg: Bag,
  sid: string,
  spec: string,
  agent: string,
  model?: string,
  level?: string,
  interrupt = false,
  without: string[] = [],
  { exact = false, signal }: { exact?: boolean; signal?: AbortSignal } = {},
): Promise<SwitchResult> {
  const unlock = await acquireLock(cfg.state + ".switch.lock", true, signal);
  if (!unlock) throw Error("another harness switch is in progress");
  let releaseWork: (() => void) | null = null;
  try {
    const { id: bid } = switchTarget(cfg, sid, loadState(cfg), spec, exact);
    releaseWork = await acquireLock(workLockPath(cfg, bid), false, signal);
    const st = loadState(cfg);
    const old = switchTarget(cfg, sid, st, spec, exact);
    if (old.id !== bid) throw Error("The original block changed before the switch. Reconnect before retrying.");
    idle(old, interrupt);
    const c = loadBurst(cfg);
    // Rejected here, the incumbent keeps running untouched: nothing is interrupted, recorded or started before it.
    const chosen = selection(cfg, c, { ...old, spawn: st.spawned[bid] || {} }, agent, model, level, without);
    requireAvailable(chosen.skills);
    const supervised = (await running(bid)) !== null;
    if (!["agent", "orchestrator", "recorder"].includes(old.role) && !supervised)
      throw Error(old.name + " is not an agent block");
    const snapshot = await collect(cfg, { sid }),
      b = findBlock(snapshot.blocks, bid);
    idle(b, interrupt);
    const warnings: string[] = [];
    if (chosen.from === "profile")
      warnings.push(`note: ${b.name} has no recorded skills (started before rex-effort recorded them): it gets profile ${b.spawn.profile}'s current skills`);
    const oldKind = b.spawn?.kind || harnessOf(b);
    if (oldKind === "codex" && !st.transcripts[bid]) await recordRollouts(cfg, [b]);
    if (interrupt && b.state === "working") {
      rex("send-key", "-s", sid, "-b", bid, "escape");
      let stopped = false;
      for (let i = 0; i < 30 && !stopped; i++) {
        stopped = ["idle", "blocked", "done"].includes(rawBlocks(sid, cfg).find((x) => x.id === bid)?.state);
        if (!stopped) await sleep(200, undefined, { signal });
      }
      if (!stopped) throw Error("the current agent did not acknowledge the interrupt; switch stopped");
    }
    const token = randomUUID().replaceAll("-", ""),
      next = await prepare(cfg, b, c, agent, chosen, token, snapshot),
      at = new Date().toISOString();
    let candidate = bid,
      placement: "untouched" | "uncertain" | "swapped" = "untouched";
    const verify = async () => {
      if (!(await settle(sid, candidate, c.agents[agent].dialogs || {}, signal)).started) return false;
      for (let i = 0; i < 20; i++) {
        signal?.throwIfAborted();
        const records: Bag[] = call(sid, candidate, "program_status").records || [];
        if (
          (await running(candidate)) &&
          records.some((r) => harnessOf(r) === next.kind) &&
          (next.kind !== "claude" || loadState(cfg).starting[token]?.transcript_path)
        )
          return true;
        await sleep(250, undefined, { signal });
      }
      return false;
    };
    const commit = () =>
      updateState(cfg, (s) => {
        if (candidate !== bid) move(s, bid, candidate);
        if (s.spawned[candidate])
          Object.assign(s.spawned[candidate], {
            kind: next.kind,
            agent,
            model: chosen.model,
            model_source: chosen.model_source,
            skills: recorded(chosen.skills),
            ...(without.length ? { skills_without: [...(s.spawned[candidate].skills_without || []), ...without] } : {}),
          });
        const hook = s.starting[token];
        delete s.starting?.[token];
        putTranscript(s, candidate, next.thread || hook || { session_id: token }, next.kind);
        Object.assign(s.transcripts[candidate], { switch_at: at, switch_model: next.model });
        (s.generation ??= {})[candidate] = token;
      });
    try {
      signal?.throwIfAborted();
      updateState(cfg, (s) => {
        (s.starting ??= {})[token] = null;
      });
      if (supervised) await replace(bid, next.argv, verify, commit, [resolve(cfg.state), token]);
      else {
        candidate = JSON.parse(
          rex(
            "window",
            "new",
            "Harness switch",
            "-s",
            sid,
            "-c",
            next.path,
            "--focus=false",
            "--json",
            "--",
            ...supervisorCommand(next.argv, undefined, next.hold),
          ),
        ).block_ids[0];
        if (!(await verify())) throw Error(agent + " did not start in the replacement block");
        const live = findBlock(rawBlocks(sid, cfg), bid);
        idle(live, interrupt);
        api(sid, "session.set_block_label", { block_id: candidate, label: live.label || b.name });
        if (live.placed) {
          const view = JSON.parse(rex("session", "inspect", sid, "--json")),
            win = view.windows.find((w: Bag) => w.window_id === live.window);
          if (!win) throw Error("the original window no longer exists");
          placement = "uncertain";
          api(sid, "session.swap_blocks", { block_id: bid, other_block_id: candidate });
          placement = "swapped";
          if ([win.zoomed_block_id, win.tiled_zoomed_block_id].includes(bid))
            api(sid, "session.zoom_block", { window_id: live.window, zoom: true });
          else if (win.focused_block_id === bid && view.active_window_id === live.window)
            api(sid, "session.focus_block", { block_id: candidate });
        } else api(sid, "session.detach_block", { block_id: candidate });
        commit();
      }
    } catch (e) {
      // State is the decision. A caller losing the final reply after fsync must not undo a committed trial.
      if (loadState(cfg).generation?.[candidate] !== token) {
        const cleanup: string[] = [];
        const restore = async (run: () => unknown) => {
          try { await run(); } catch (error) { cleanup.push(error instanceof Error ? error.message : String(error)); }
        };
        await withCommandDeadline(Date.now() + 10_000, async () => {
          if (candidate !== bid) {
            if (placement === "uncertain") cleanup.push("Rex did not confirm the terminal swap");
            if (placement === "swapped") await restore(() => api(sid, "session.swap_blocks", { block_id: bid, other_block_id: candidate }));
            // A lost swap response leaves either block in the original window. Keep both until placement is known.
            if (!cleanup.length) await restore(() => rex("block", "close", "-s", sid, candidate));
          }
          if (next.thread) await restore(() => interruptThread(next.thread!.session_id));
          await restore(() => updateState(cfg, (s) => {
            delete s.starting?.[token];
          }));
        });
        if (cleanup.length) throw Error(`Switch failed in ${sid}. Check original block ${bid}${candidate !== bid ? ` and replacement ${candidate}` : ""}: ${cleanup.join(". ")}`, { cause: e });
        throw e;
      }
    }
    try {
      record(cfg, "switch", { at, block: candidate, name: b.name, from: oldKind, to: next.kind, model: next.model });
    } catch (error) {
      warnings.push(`The switch committed, but its action could not be logged: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (candidate !== bid) {
      try { rex("block", "close", "-s", sid, bid); }
      catch (error) { warnings.push(`The switch committed, but previous block ${bid} remains: ${error instanceof Error ? error.message : String(error)}`); }
    }
    return { block: candidate, previousBlock: bid, session: sid, checkout: next.path ?? null, ...(warnings.length ? { warnings } : {}) };
  } finally {
    releaseWork?.();
    unlock();
  }
}
