import { dirname, join } from "node:path";
import { validFinishedUpkeep, type UpkeepPreview, type UpkeepRequest, type UpkeepResult, type UpkeepSelection } from "../shared/upkeep.ts";
import { acquireLock, effortSession, findBlock, loadConfig, loadState, record, requireEffort, sessions, successor, type Bag } from "./core.ts";
import { collect } from "./model.ts";
import { closePlanned, retireFinishedPlanned, retirePlanned, sweep } from "./upkeep.ts";
import { UpkeepPlan } from "./upkeepPlan.ts";

export { UPKEEP_TIMEOUT_MS } from "../shared/upkeep.ts";

async function run(cfg: Bag, req: UpkeepRequest, plan: UpkeepPlan) {
  if (req.block && req.action !== "retire") throw Error("A block can only be selected for retirement.");
  if (req.skip?.length && req.action !== "sweep") throw Error("Only sweep can skip resources.");
  const sid = effortSession(cfg, sessions())?.session_id ?? null;
  plan.session = sid;
  if (req.finishedOnly) {
    const block = req.block!;
    if (!sid) plan.keep("block:" + block, block, "the owning Rex session is no longer present");
    else await retireFinishedPlanned(cfg, sid, block, plan);
    return;
  }
  const d = sid ? await collect(cfg, { sid, panelErrors: req.action === "sweep" }) : { sid: null, blocks: [], retire: [] };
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
  const identity = [cfg.state, cfg.session, request.action, request.block ?? null, !!request.exactBlock];
  // Existing explicit and sweep receipts retain their original fingerprints.
  return JSON.stringify(request.finishedOnly ? [...identity, "finished-only"] : identity);
}

// Sweep, retire (an effort's finished blocks) and archive act on an effort's own records and blocks. A plain Rex session
// has neither, so both entry points refuse them for every caller (CLI, desktop, browser) before taking a lock or reading
// Rex. Closing one named block (`retire BLOCK`, the app's Retire / Stop on a block row) works in any session.
function requireUpkeepScope(cfg: Bag, request: UpkeepRequest) {
  if (!(request.action === "retire" && request.block)) requireEffort(cfg);
}
export async function previewUpkeep(cfg: Bag, request: UpkeepRequest, signal?: AbortSignal): Promise<UpkeepPreview> {
  if (!validFinishedUpkeep({ ...request })) throw Error("Finished retirement requires an exact block.");
  requireUpkeepScope(cfg, request);
  const plan = new UpkeepPlan(scope(cfg, request), undefined, signal);
  await run(cfg, request, plan);
  return plan.preview;
}

export async function applyUpkeep(
  cfg: Bag, request: UpkeepRequest, expected?: UpkeepSelection[], signal?: AbortSignal, actor?: string | null,
): Promise<UpkeepResult> {
  if (!validFinishedUpkeep({ ...request, expected }, true))
    throw Error("Finished retirement requires one exact confirmed preview.");
  requireUpkeepScope(cfg, request);
  signal?.throwIfAborted();
  // Another cleanup of this effort (an orchestrator retiring its burst) holds the lock for seconds: wait for it, then
  // compare with what it left. One that outlasts the wait is reported on each resource, as any other refusal is.
  const release = await waitForCleanup(join(dirname(cfg.state), "upkeep.lock"), signal);
  if (!release) {
    const busy = "Another cleanup of this effort is still running. Preview again after it finishes.";
    if (!expected) throw Error(busy);
    const reason = "another cleanup of this effort was still running";
    return { lines: [busy], resources: expected.map(({ id }) => ({ id, label: "previewed resource", status: "stale", reason })) };
  }
  try {
    const selection = expected ?? (await previewUpkeep(cfg, request, signal)).resources;
    signal?.throwIfAborted();
    const plan = new UpkeepPlan(scope(cfg, request), selection, signal);
    plan.actor = actor;
    await run(cfg, request, plan);
    return plan.finish();
  } finally { release(); }
}

/** How long apply waits for another cleanup of the same effort to finish (tests shorten it). */
export const cleanupWait = { ms: 30_000 };

async function waitForCleanup(path: string, signal?: AbortSignal): Promise<(() => void) | null> {
  const waited = AbortSignal.timeout(cleanupWait.ms);
  try {
    return await acquireLock(path, false, signal ? AbortSignal.any([signal, waited]) : waited);
  } catch (error) {
    if (signal?.aborted || !waited.aborted) throw error;
    return null;
  }
}

export function runWorkflowOperation(
  op: "upkeep.preview" | "upkeep.apply", req: UpkeepRequest & { expected?: UpkeepSelection[]; actor?: string | null }, signal?: AbortSignal,
) {
  const cfg = loadConfig(req.effort, { allowPath: false });
  if (op === "upkeep.preview") return previewUpkeep(cfg, req, signal);
  if (op === "upkeep.apply") return applyUpkeep(cfg, req, req.expected, signal, req.actor);
  throw Error("Unknown upkeep operation.");
}
