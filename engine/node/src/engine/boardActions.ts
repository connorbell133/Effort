import { fill } from "./burst.ts";
import { api, deliverText, rex, sendText, staleAcceptance, updateState, type Bag } from "./core.ts";

export function jump(sid: string, b: Bag) {
  if (b.placed) {
    api(sid, "session.focus_block", { block_id: b.id });
    return;
  }
  let win = JSON.parse(rex("session", "inspect", sid, "--json")).windows.find((w: Bag) => w.label === "Block");
  if (!win) {
    win = JSON.parse(rex("window", "new", "Block", "-s", sid, "--focus=false", "--json"));
    api(sid, "session.move_block", { block_id: b.id, anchor_block_id: win.block_ids[0] });
    rex("block", "close", win.block_ids[0]);
  } else {
    const shown: string[] = win.layers.flatMap((l: Bag) => l.blocks.map((v: Bag) => v.block_id));
    if (!shown.includes(b.id)) api(sid, "session.move_block", { block_id: b.id, anchor_block_id: shown[0] });
    for (const id of shown.filter((id) => id !== b.id)) api(sid, "session.detach_block", { block_id: id });
  }
  api(sid, "session.focus_window", { window_id: win.window_id });
}

/** The caller holds the block's work lock from validation through delivery and acknowledgement. */
export function itemAction(cfg: Bag, block: Bag, kind: "ask" | "done", reply?: string) {
  if (reply !== undefined) {
    staleAcceptance(cfg, block.id);
    sendText(block.id, reply, block.app);
  }
  const value = block.signal?.at || (kind === "ask" ? block.question_id || block.question : block.done);
  updateState(cfg, st => {
    st[kind === "ask" ? "answered" : "done_seen"][block.id] = value;
  });
}

export function sendKickoff(cfg: Bag, block: Bag, ticket: string) {
  deliverText(cfg, block.id, fill(cfg.kickoff, { ticket: ticket.toUpperCase() }), block.app, { kind: "effort", purpose: "kickoff" });
}
