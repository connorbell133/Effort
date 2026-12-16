import { dirname, join } from "node:path";
import type { UpkeepPreview, UpkeepRequest, UpkeepResult, UpkeepSelection } from "../shared/upkeep.ts";
import { acquireLock, findBlock, loadConfig, loadState, record, requireEffort, sessions, successor, type Bag } from "./core.ts";
import { collect } from "./model.ts";
import { closePlanned, retirePlanned, sweep } from "./upkeep.ts";
import { UpkeepPlan } from "./upkeepPlan.ts";

export { UPKEEP_TIMEOUT_MS } from "../shared/upkeep.ts";

async function run(cfg: Bag, req: UpkeepRequest, plan: UpkeepPlan) {
  if (req.block && req.action !== "retire") throw Error("A block can only be selected for retirement.");
  if (req.skip?.length && req.action !== "sweep") throw Error("Only sweep can skip resources.");
  const sid = sessions().find(s => s.label === cfg.session || s.session_id === cfg.session)?.session_id ?? null;
  plan.session = sid;
  const d = sid ? await collect(cfg, { sid }) : { sid: null, blocks: [], retire: [] };
  if (plan.actor?.startsWith("block:") && !d.blocks.some((b: Bag) => b.id === plan.actor)) plan.actor = null;
  if (req.action === "close") {
    await closePlanned(cfg, d, plan);
    return;
  }
  if (!sid) throw Error("no Rex session named " + cfg.session);
  if (req.action === "sweep") {
    const got: Bag = {};
    await sweep(cfg, d, plan, new Set(req.skip), got);
    if (!plan.dry) record(cfg, "sweep", { ...got, ...plan.attribution });
    return;
  }
  const targets = req.block
    ? [findBlock(d.blocks.filter((b: Bag) => b.role !== "cockpit"), successor(loadState(cfg), req.block))]
    : d.retire;
  if (req.exactBlock && (!req.block || targets[0]?.id !== req.block))
    throw Error("This Rex block was replaced. Refresh the Board before closing its replacement.");
  for (const b of targets) await retirePlanned(cfg, sid, b, plan, !!req.block);
}

function scope(cfg: Bag, request: UpkeepRequest): string {
  // Use the resolved effort. A selection cannot target a different effort or another action.
  return JSON.stringify([cfg.state, cfg.session, request.action, request.block ?? null, !!request.exactBlock]);
}

// Sweep, retire and archive act on an effort's own records and blocks. A plain Rex session has neither, so both entry
// points refuse it for every caller (CLI, desktop, browser) before taking a lock or reading Rex.
export async function previewUpkeep(cfg: Bag, request: UpkeepRequest, signal?: AbortSignal): Promise<UpkeepPreview> {
  requireEffort(cfg);
  const plan = new UpkeepPlan(scope(cfg, request), undefined, signal);
  await run(cfg, request, plan);
  return plan.preview;
}

export async function applyUpkeep(
  cfg: Bag, request: UpkeepRequest, expected?: UpkeepSelection[], signal?: AbortSignal, actor?: string | null,
): Promise<UpkeepResult> {
  requireEffort(cfg);
  signal?.throwIfAborted();
  const release = await acquireLock(join(dirname(cfg.state), "upkeep.lock"), true, signal);
  if (!release) throw Error("Another cleanup is in progress for this effort. Preview again after it finishes.");
  try {
    const selection = expected ?? (await previewUpkeep(cfg, request, signal)).resources;
    signal?.throwIfAborted();
    const plan = new UpkeepPlan(scope(cfg, request), selection, signal);
    plan.actor = actor;
    await run(cfg, request, plan);
    return plan.finish();
  } finally { release(); }
}

export function runWorkflowOperation(
  op: "upkeep.preview" | "upkeep.apply", req: UpkeepRequest & { expected?: UpkeepSelection[]; actor?: string | null }, signal?: AbortSignal,
) {
  const cfg = loadConfig(req.effort, { allowPath: false });
  if (op === "upkeep.preview") return previewUpkeep(cfg, req, signal);
  if (op === "upkeep.apply") return applyUpkeep(cfg, req, req.expected, signal, req.actor);
  throw Error("Unknown upkeep operation.");
}
