import { dirname, join } from "node:path";
import { blockChain } from "../shared/blockChain.ts";
import { collapseInRex } from "./collapseInRex.ts";
import { bindSession, effortSession, acquireLock, loadState, rawBlocks, record, rex, root, sessions, updateState, type Bag } from "./core.ts";
import { bundle, harness, kind, loadBurst, resumeCommand } from "./burst.ts";
import { move, selection, settle } from "./switch.ts";
import { supervisorCommand } from "./supervisor.ts";
import { threadHold } from "./codex.ts";

/**
 * The agent `spec` names: any Rex block it ever ran in (a full id or its last 6+ characters), its burst name, or the
 * orchestrator's name. Returns its current block, the last of its chain.
 */
export function agentBlock(cfg: Bag, st: Bag, spec: string): string {
  const known = new Set<string>([
    ...Object.keys(st.spawned), ...Object.keys(st.transcripts), ...Object.keys(st.archived),
    ...Object.keys(st.predecessors), ...Object.values<string>(st.predecessors),
  ]);
  if (st.project_lead?.block) known.add(st.project_lead.block);
  const nameOf = (id: string) =>
    st.spawned[id]?.name ?? st.archived[id]?.name ??
    (id === st.project_lead?.block || (st.transcripts[id] && !st.spawned[id]) ? cfg.orchestrator : undefined);
  const hits = [...known].filter((id) => id === spec || (spec.length >= 6 && id.endsWith(spec)) || nameOf(id) === spec);
  let heads = [...new Set(hits.map((id) => blockChain(st, id).at(-1)!))];
  // A name can match an old block someone replaced without a recorded link (a lead before reattach): the live one
  // wins, then the effort's current lead.
  if (heads.length > 1) heads = heads.filter((id) => !st.archived[id]);
  if (heads.length > 1 && heads.includes(st.project_lead?.block)) heads = [st.project_lead.block];
  if (heads.length !== 1)
    throw Error(heads.length ? `${heads.length} agents match ${JSON.stringify(spec)}: ${heads.join(", ")}` : `no agent ${JSON.stringify(spec)} in ${cfg.name}`);
  return heads[0]!;
}

/**
 * Open an agent again whose Rex block (or whole session) is gone: its harness resumes the conversation recorded for
 * it (Claude session, Codex thread) in a new block, and the agent's state, chat and routes follow it there. An agent
 * whose block is still running is left alone.
 */
type ReopenProvisioning = { requestId: string; onDispatch(): void };

export async function reopen(cfg: Bag, spec: string, signal?: AbortSignal, provisioning?: ReopenProvisioning) {
  const release = (await acquireLock(cfg.state + ".reopen.lock", false, signal))!;
  try {
    return await reopenLocked(cfg, spec, signal, provisioning);
  } finally {
    release();
  }
}

async function reopenLocked(cfg: Bag, spec: string, signal?: AbortSignal, provisioning?: ReopenProvisioning) {
  const st = loadState(cfg),
    id = agentBlock(cfg, st, spec),
    agent = blockChain(st, id)[0]!;
  const listed = sessions();
  const live = effortSession(cfg, listed) ?? (st.project_lead?.block === id ? listed.find((s) => s.session_id === st.project_lead.session) : undefined);
  const current = live && rawBlocks(live.session_id, cfg).find((b) => b.id === id);
  if (current && current.state !== "exited")
    return { effort: cfg.name, block: id, session: live!.label, agent, reopened: false };
  const conversation = st.transcripts[id];
  if (!conversation?.session_id) throw Error(`${spec} has no recorded conversation to resume`);
  const sp = st.spawned[id] || {},
    gone = st.archived[id] || {},
    lead = st.project_lead?.block === id,
    name: string = sp.name || gone.name || cfg.orchestrator || "Orchestrator",
    path: string | undefined = sp.dir || gone.cwd || cfg.project?.root || cfg.checkout;
  if (!path) throw Error(`no checkout is recorded for ${name}`);
  const c = loadBurst(cfg),
    harnessName: string = sp.agent || cfg.agent_cmd || (conversation.kind === "codex" ? "codex" : "claude");
  const chosen = selection(cfg, c, { name, role: sp.name ? "agent" : "orchestrator", cwd: path, spawn: sp }, harnessName, sp.model ?? undefined),
    p = chosen.p,
    h = harness(c, p, "claude"),
    k = kind(c, p);
  if (k === "claude" && h.plugin && !p.plugin) p.plugin = root;
  const found = chosen.skills.map((s) => [s.name, s.path] as const);
  const skillsDir = found.length && h.skills ? bundle(found, join(dirname(cfg.state), "skills", name)) : undefined;
  const argv = supervisorCommand(resumeCommand(c, p, conversation.session_id, "claude", skillsDir), k === "claude" ? cfg.name : undefined,
    k === "codex" ? threadHold(h, conversation.session_id) : null);
  signal?.throwIfAborted();
  provisioning?.onDispatch();
  let sid: string, bid: string;
  if (live) {
    sid = live.session_id;
    bid = JSON.parse(rex("window", "new", name, "-s", sid, "-c", path, "--focus=false", "--json", "--", ...argv)).block_ids[0];
  } else {
    // The whole session went with it (Rex quit or restarted): bring the effort's session back around this agent.
    const made = JSON.parse(rex("api", "call", "session.create", JSON.stringify({
      label: cfg.session,
      initial_windows: [{
        window_label: name,
        layout: { block: { flavor: "com.superlogical.terminal.shell", label: name, options: { command: argv, cwd: path, login: true, interactive: true } } },
      }],
    })));
    sid = made.session_id;
    bid = made.initial_windows[0].block_ids[0];
    bindSession(cfg, sid);
    collapseInRex(c, sid);
  }
  updateState(cfg, (s) => {
    move(s, id, bid);
    // The same conversation goes on: keep a record the SessionStart hook already made for the new block.
    s.transcripts[bid] ??= s.transcripts[id];
    delete s.transcripts[id];
    delete s.archived[id];
    // A lead is verified the way a new one is (`project-lead` checks a starting lead); a burst settles here.
    if (lead) s.project_lead = {
      session: sid, block: bid, starting: true,
      ...(provisioning && { reopened_request: provisioning.requestId }),
    };
  });
  record(cfg, "reopen", { block: bid, from: id, agent, name, conversation: conversation.session_id });
  if (!lead && !(await settle(sid, bid, h.dialogs || {})).started) throw Error(`${name} did not start in its new block ${bid}`);
  return { effort: cfg.name, block: bid, session: cfg.session, agent, reopened: true };
}
