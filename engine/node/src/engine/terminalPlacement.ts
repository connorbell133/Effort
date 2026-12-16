import { acquireLock, api, loadState, rawBlocks, rex, effortSessionId, type Bag } from "./core.ts";
import { roles } from "./model.ts";

/** Both the private worker and explicit CLI compatibility path take the burst placement lock. */
export async function changePlacement(cfg: Bag, detach: boolean, signal?: AbortSignal) {
  const release = (await acquireLock(cfg.state + ".burst.lock", false, signal))!;
  try {
    const sid = effortSessionId(cfg);
    const blocks = rawBlocks(sid, cfg);
    const moved: string[] = [];
    if (detach) {
      const { spawned } = loadState(cfg);
      for (const block of roles(cfg, blocks)) {
        if (!block.placed || !spawned[block.id] || block.wlabel === "Block" || ["cockpit", "orchestrator"].includes(block.role)) continue;
        const label = block.folder + "/" + block.name;
        api(sid, "session.set_block_label", { block_id: block.id, label });
        api(sid, "session.detach_block", { block_id: block.id });
        moved.push(label);
      }
    } else {
      for (const block of blocks.filter(row => !row.placed)) {
        const window = JSON.parse(rex("window", "new", block.name, "-s", sid, "--focus=false", "--json"));
        const anchor = window.block_ids[0];
        try {
          api(sid, "session.move_block", { block_id: block.id, anchor_block_id: anchor });
        } finally {
          rex("block", "close", anchor);
        }
        moved.push(block.name);
      }
    }
    return moved;
  } finally {
    release();
  }
}

