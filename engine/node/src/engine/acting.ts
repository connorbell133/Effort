import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { acquireLock, actions, api, deliverText, serveLockPath, updateState, type Bag } from "./core.ts";
import { typing } from "./blockControl.ts";
import { fill } from "./burst.ts";
import { seen, unmet } from "./model.ts";
import { accepted } from "../shared/blockStatus.ts";
import { idle, requestProof } from "./recorder.ts";
import { startStandaloneQueue, type QueueScheduler } from "./queue.ts";

// Every Board entry point yields to serve, including a one-shot board while serve is still loading its first snapshot.
export async function holdEngine(cfg: Bag, who: "serve" | "board", existing: (() => void) | null = null) {
  const probe = who === "board" ? await acquireLock(serveLockPath, true) : null;
  if (who === "board" && !probe) {
    existing?.();
    return null;
  }
  try {
    if (existing) return existing;
    const path = join(dirname(cfg.state), "engine.lock");
    const release = await acquireLock(path, true);
    if (release) {
      try {
        writeFileSync(path, who + " " + process.pid + "\n");
      } catch (error) {
        release();
        throw error;
      }
    }
    return release;
  } finally {
    probe?.();
  }
}

export interface DetachMemo {
  known: Set<string> | null;
  first: Map<string, number>;
}
export const detachMemo = (): DetachMemo => ({ known: null, first: new Map() });

export function dueDetach(cfg: Bag, blocks: Bag[], memo: DetachMemo, now = Date.now()): Bag[] {
  if (!memo.known) {
    memo.known = new Set(blocks.map((b) => b.id));
    return [];
  }
  if (cfg.auto_detach === false) return [];
  const out: Bag[] = [];
  for (const b of blocks) {
    if (memo.known.has(b.id)) continue;
    if (!memo.first.has(b.id)) memo.first.set(b.id, now);
    if (b.placed && !b.predecessor && b.wlabel !== "Harness switch" && now - memo.first.get(b.id)! <= 600000) {
      // Only blocks Effort started itself (bursts, recorders), never an agent or server someone else runs in the session.
      // Burst records the block once it settles, so an unrecorded block keeps its chance until the window closes.
      if (!["agent", "service", "recorder"].includes(b.role) || !Object.keys(b.spawn ?? {}).length ||
          b.wlabel === "Block" || b.wlabel?.startsWith("Board"))
        continue;
      out.push(b);
    }
    memo.first.delete(b.id);
    memo.known.add(b.id);
  }
  return out;
}

export function dueNotices(blocks: Bag[], st: Bag, texts: Bag): [string, string, string][] {
  const out: [string, string, string][] = [];
  for (const b of blocks) {
    if (b.role !== "agent" || !b.signal) continue;
    for (const kind of ["done", "ask"]) {
      const key = kind.toUpperCase() + ":" + b.id;
      if (b[kind] && !seen(st.pushed[key], b.signal))
        out.push([key, b.signal.at, fill(texts["notice_" + kind], { name: b.name, what: b[kind] })]);
    }
  }
  return out;
}

export function dueNudges(cfg: Bag, blocks: Bag[], st: Bag, conf: Bag, now = Date.now()): [Bag, string][] {
  const out: [Bag, string][] = [];
  for (const b of blocks) {
    const left: [string, string][] = b.left ?? (b.role === "agent" ? unmet(b, conf.check_commands, conf.texts) : []);
    if (!left.length || accepted(b.verdict) || !["idle", "done"].includes(b.state) || b.question || !b.since) continue;
    const since = Date.parse(b.since),
      rec = st.nudged[b.id] || {},
      check = left[0][0],
      pr = b.prs?.[0];
    if (now - since < cfg.nudge_after * 1000 || (rec.n || 0) >= cfg.nudge_max || Date.parse(rec.at) >= since) continue;
    if (check === "green" && ["PENDING", "EXPECTED"].includes(pr?.ci)) continue;
    const next = fill(conf.nudges[check] || conf.texts.next, {
      check,
      report: b.spawn?.report || "",
      done: cfg.done_marker,
      name: b.name,
      n: pr?.n || "",
    });
    out.push([b, fill(conf.texts.nudge, { left: left.map(([, label]) => label).join("; "), next })]);
  }
  return out;
}

/**
 * What a shared checkout raises, once each: a file two blocks changed and a change outside a block's area (to the
 * orchestrator and the blocks concerned), and what the guard saw but Git could not refuse (to the orchestrator).
 */
export function dueCheckoutNotices(d: Bag, st: Bag, texts: Bag, log: Bag[], now = Date.now()): [string, string[], string][] {
  const out: [string, string[], string][] = [];
  for (const c of d.checkouts ?? []) {
    for (const x of c.collisions ?? []) {
      const key = "COLLIDE:" + c.path + ":" + x.path + ":" + x.blocks.join(",");
      if (!st.pushed[key]) out.push([key, x.blocks, fill(texts.collision, { checkout: c.path, path: x.path, blocks: x.blocks.join(" and ") })]);
    }
    for (const x of c.outside ?? []) {
      const key = "OUTSIDE:" + c.path + ":" + x.path + ":" + x.block;
      if (!st.pushed[key])
        out.push([key, [x.block], fill(texts.outside, { checkout: c.path, path: x.path, block: x.block, owns: x.owns.join(", ") })]);
    }
  }
  for (const a of log) {
    if (a.action !== "guard" || (a.refused && a.what !== "edit-collision") || now - Date.parse(a.at) > 3_600_000) continue;
    const key = "GUARD:" + a.at + ":" + a.block;
    if (!st.pushed[key]) out.push([key, a.blocks ?? [], fill(texts.notice_guard, { name: a.name, text: a.text })]);
  }
  return out;
}

export function autoCheckouts(cfg: Bag, d: Bag) {
  const orch = d.agent_blocks.find((b: Bag) => b.role === "orchestrator");
  updateState(cfg, (st: Bag) => {
    const due = dueCheckoutNotices(d, st, d.conf.texts, actions(cfg, 200));
    // While the human types into the orchestrator, wait: a notice marked sent must have reached it.
    if (!due.length || (orch && cfg.notify_orchestrator && typing(orch.id, cfg.typing_marker))) return;
    for (const [key, names, msg] of due) {
      const to = [...(orch && cfg.notify_orchestrator ? [orch] : []), ...d.agent_blocks.filter((b: Bag) => names.includes(b.name) && b !== orch)];
      try {
        for (const b of to) deliverText(cfg, b.id, msg, b.app, { kind: "effort", purpose: "notice" });
      } catch (error) {
        console.error(String(error));
        continue;
      }
      st.pushed[key] = new Date().toISOString();
    }
  });
}
export function autoNotify(cfg: Bag, d: Bag) {
  const orch = d.agent_blocks.find((b: Bag) => b.role === "orchestrator");
  if (!orch || !cfg.notify_orchestrator) return;
  updateState(cfg, (st: Bag) => {
    const notices = dueNotices(d.agent_blocks, st, d.conf.texts);
    if (!notices.length || typing(orch.id, cfg.typing_marker)) return;
    // Persist delivered notices even if a later send fails.
    for (const [key, at, msg] of notices) {
      try {
        deliverText(cfg, orch.id, msg, orch.app, { kind: "effort", purpose: "notice" });
      } catch (error) {
        console.error(String(error));
        break;
      }
      st.pushed[key] = at;
    }
  });
}

/** Start the queued bursts whose block was accepted (`burst --after`) and is not working. */
export async function startDue(cfg: Bag, blocks: Bag[], schedule: QueueScheduler = startStandaloneQueue) {
  try {
    await schedule(cfg, blocks.filter((b) => b.state === "working").map((b) => b.id));
  } catch (error) {
    console.error("rex-effort: queued bursts: " + error);
  }
}

export async function autoAct(cfg: Bag, d: Bag, memo: DetachMemo, full = true, schedule?: QueueScheduler) {
  const rc = d.recorder;
  if (full && rc?.auto && rc.setup === "self" && d.todo.length) {
    const free = idle(d.recorders);
    d.sent = [];
    d.queued = [];
    updateState(cfg, (st: Bag) => {
      for (const p of d.todo) {
        const pending = st.requested[p.repo + "#" + p.n];
        if (pending?.sha === p.head || (pending?.dispatch === "pending" && !pending.answered)) continue;
        const r = free.shift();
        if (!r) {
          d.queued.push(p.n);
          continue;
        }
        try {
          d.sent.push([r.name, requestProof(rc, p, r, st, false, d.conf?.texts, cfg)]);
        } catch (error) {
          console.error(String(error));
        }
      }
      d.requested = st.requested;
    });
  }
  updateState(cfg, (st: Bag) => {
    for (const [b, msg] of dueNudges(cfg, d.agent_blocks, st, d.conf)) {
      try {
        if (typing(b.id, cfg.typing_marker)) continue;
        deliverText(cfg, b.id, msg, b.app, { kind: "effort", purpose: "nudge" });
        st.nudged[b.id] = { n: (st.nudged[b.id]?.n || 0) + 1, at: new Date().toISOString() };
      } catch (error) {
        console.error(String(error));
      }
    }
  });
  autoNotify(cfg, d);
  autoCheckouts(cfg, d);
  await startDue(cfg, d.blocks, schedule);
  for (const b of dueDetach(cfg, d.blocks, memo)) {
    try {
      api(d.sid, "session.set_block_label", { block_id: b.id, label: b.folder + "/" + b.name });
      api(d.sid, "session.detach_block", { block_id: b.id });
      b.placed = false;
    } catch (error) {
      console.error("rex-effort: detach " + b.name + ": " + error);
    }
  }
}
