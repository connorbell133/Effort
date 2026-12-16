import {
  EngineError, type BurstCliOptions, type BurstCliSelection, type CallerBurstResolve, type CallerBurstSelection,
  type CallerBurstCheck, type CallerBurstCreate, type EngineParams,
} from "../shared/engineProtocol.ts";
import type { Bag } from "./core.ts";

/** Supplied by the host entry point, independently of the wire request. */
export type CallerBurstAuthority = { local: boolean; checkoutApproved?: boolean; actor?: string };

// The installed CLI writes options in this order. The existing receipt hash includes that nested order.
const cliOptionOrder = [
  "profile", "name", "repo", "dir", "in", "branch", "base", "replace", "move_to", "after", "from_orchestrator",
  "approved", "as", "agent", "model", "level", "until", "shared", "skill", "without_skill", "fork", "parent",
  "holds", "owns", "from_last_commit", "ask_writer",
] as const satisfies readonly (keyof BurstCliOptions)[];

function requireLocalBurst(authority: CallerBurstAuthority) {
  if (!authority.local) throw new EngineError("invalid_request", "Caller-aware bursts require trusted local access.");
}

/** Reuse the CLI resolver, including its standing session and in-effort block rules. */
export function callerBurstResolveInput(
  { effort, caller: { block, session }, intent }: CallerBurstResolve, authority: CallerBurstAuthority,
): EngineParams<"burst.cli.resolve"> {
  requireLocalBurst(authority);
  return { effort, block, session, check: intent === "check" };
}

export function callerBurstSelection({ effort, mode, block }: BurstCliSelection, cwd: string): CallerBurstSelection {
  return { effort, mode, caller: { cwd, ...(block && { block }) } };
}

export function callerBurstCheckInput(
  { effort, mode, caller: { cwd, block }, options }: CallerBurstCheck, authority: CallerBurstAuthority,
): EngineParams<"burst.cli.check"> {
  requireLocalBurst(authority);
  // The caller's block selects context. Only the host can supply checkout approval.
  const requested = { ...options, approved: authority.checkoutApproved };
  const ordered = Object.fromEntries(cliOptionOrder
    .filter(key => requested[key] !== undefined)
    .map(key => [key, requested[key]]));
  return { effort, mode, block, cwd, options: ordered };
}

/** Use the existing worker input so progress and receipt handling use the same submission path. */
export function callerBurstCreateInput(
  { requestId, task, brief, ...check }: CallerBurstCreate, authority: CallerBurstAuthority,
): EngineParams<"burst.cli.create"> {
  return {
    ...callerBurstCheckInput(check, authority), requestId, task,
    brief: brief && { source: brief.source, text: brief.text }, by: authority.actor,
  };
}

/** Call for fresh work after receipt reconciliation. A lost reply can outlive the original block. */
export async function requireFreshBurstCaller(
  { block, mode }: Pick<BurstCliSelection, "block" | "mode">, selectedConfig: () => Bag,
) {
  if (!block) return;
  if (mode === "effort" || mode === "session") {
    const { effortSessionId, rawBlocks } = await import("./core.ts");
    const cfg = selectedConfig();
    if (rawBlocks(effortSessionId(cfg), cfg).some(row => row.id === block)) return;
  }
  throw new EngineError("invalid_request", "The calling Rex block is no longer in the selected burst session.");
}

/** Reopen the exact selection returned by resolve without granting a stale mode access to a new target. */
export async function loadCallerBurstScope(selection: BurstCliSelection): Promise<Bag> {
  const { loadBurstScope, standingName } = await import("./burstCliScope.ts");
  const { effort, mode } = selection;
  if ((mode === "global" && effort !== "global") || (mode === "standing" && effort !== standingName()))
    throw new EngineError("invalid_request", "The selected burst scope changed. Resolve it again.");
  const cfg = loadBurstScope(selection);
  if (mode === "session" && cfg._path)
    throw new EngineError("invalid_request", "The selected Rex session is now a configured effort. Resolve it again.");
  await requireFreshBurstCaller(selection, () => cfg);
  return cfg;
}
