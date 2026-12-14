import { resolve } from "node:path";
import { DIRECT_ENGINE_ENV, EngineError, type EngineOperation, type EngineParams, type EngineResult } from "../shared/engineProtocol.ts";
import type { Bag } from "./core.ts";
import { requestLocalOperation } from "./operationClient.ts";
import { hasCallerGitEnvironment } from "./workflowEnvironment.ts";

export type CallerExecutionContext = Readonly<{ cwd: string; standalone: boolean }>;
type Options = { timeoutMs?: number; hostCompatible?: () => boolean };

/** Capture only local selection facts. The invoking process keeps its own environment and checkout. */
export function callerExecutionContext(cfg: Bag, effortArgument = ""): CallerExecutionContext {
  const cwd = process.cwd();
  const selected = resolve(cwd, effortArgument);
  const selectedConfig = typeof cfg._path === "string" && resolve(cwd, cfg._path) === selected;
  const explicitConfig = effortArgument.includes("/") || (effortArgument.endsWith(".json") && (selectedConfig || !cfg._path));
  if (explicitConfig && !selectedConfig)
    throw new EngineError("invalid_request", "The explicit effort config path did not resolve to the selected file.");
  return {
    cwd,
    standalone: explicitConfig || hasCallerGitEnvironment() || process.env[DIRECT_ENGINE_ENV] === "1",
  };
}

/** Both choices enter engine code. A local retry is possible only when no host operation was dispatched. */
export async function executeCallerOperation<K extends EngineOperation>(
  cfg: Bag, caller: CallerExecutionContext, op: K, params: EngineParams<K>,
  standalone: () => Promise<EngineResult<K>>, options: Options = {},
): Promise<EngineResult<K>> {
  if ("effort" in params && params.effort !== cfg.name)
    throw new EngineError("invalid_request", "The operation's effort does not match the selected configuration.");
  if (!caller.standalone && options.hostCompatible?.() !== false) {
    const hosted = await requestLocalOperation(cfg, op, params, undefined, { timeoutMs: options.timeoutMs });
    if (hosted) return hosted.result;
  }
  return standalone();
}
