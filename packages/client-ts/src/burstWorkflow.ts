import type { Client, RequestOptions } from "./index.js";
import { canUseNodeHelper, EngineError, type BurstCreateReceipt, type EngineParams, type EngineResult } from "./protocol.js";
import { PROVISIONING_REPLY_TIMEOUT_MS, type ProvisionedEffort, type ProvisioningOperation, type ProvisioningReceipt } from "./provisioning.js";

type BurstCheck = EngineParams<"burst.check">;
type BurstOptions = Omit<BurstCheck, "effort">;
type LaunchOptions = BurstOptions & Pick<EngineParams<"burst.create">, "task"> & { requestId?: string };
/** What an older desktop helper can also launch. A project assignment belongs to the owner alone. */
export type ManagedProvisioning = Exclude<ProvisioningOperation, "effort.project.assign">;
type ManagedOperation = "burst.check" | "burst.create" | "operation.lookup" | ManagedProvisioning | "provisioning.resume";
type OwnerRequest = Pick<Client, "requestEngine">["requestEngine"];
type LocalCompatibility = <K extends ManagedOperation>(op: K, params: EngineParams<K>, options?: RequestOptions) => Promise<EngineResult<K>>;

export interface ProvisioningAttempt {
  readonly id: string;
  readonly sealed: boolean;
  /** An externally chosen ID can only be resumed after the owner attests to its admitted request. */
  readonly canResume?: boolean;
  seal(params: object): void;
  confirm?(): void;
  forget(): void;
}

export const BURST_REPLY_TIMEOUT_MS = 125_000;

function burstParams(effort: string, options: BurstOptions): BurstCheck {
  const { profile, repo, dir, base, name, parent, after, skills, without } = options;
  if (after && (repo || dir || base)) throw Error("A dependent burst uses the preceding burst's checkout.");
  return { effort, profile, repo, dir, base, name, parent, after, skills, without };
}

const denied = (error: unknown) => error instanceof EngineError && error.code === "invalid_request";
/** Say plainly that nothing was sent. An incompatible version keeps its own message so the caller can act on it. */
const notSentMessage = (error: EngineError) => error.code === "unsupported_operation"
  ? "The running engine does not launch bursts, so this burst was not sent."
  : error.code === "unavailable_before_dispatch"
    ? "The engine is not available, so this burst was not sent. Retry once the Board reconnects."
    : error.message;
const notDispatched = (error: unknown) => error instanceof EngineError && !error.afterDispatch;

/** Use the managed operations so placement, approval and attribution stay with the owner. */
export function managedLaunches(request: OwnerRequest, makeId: () => string, compatibility?: LocalCompatibility) {
  async function dispatch<K extends ManagedOperation>(
    op: K, params: EngineParams<K>, signal?: AbortSignal, options?: RequestOptions, local?: () => void,
  ) {
    try { return await request(op, params, signal, options); }
    catch (error) {
      // The local port runs the supplied Node engine. Use it only for a Node owner that refused before dispatch.
      if (!compatibility || !canUseNodeHelper(error) || signal?.aborted) throw error;
      local?.();
      return compatibility(op, params, options);
    }
  }

  return {
    async check(effort: string, options: BurstOptions = {}, signal?: AbortSignal) {
      return dispatch("burst.check", burstParams(effort, options), signal);
    },
    async launch(effort: string, options: LaunchOptions, signal?: AbortSignal): Promise<{ receipt: BurstCreateReceipt; via: "owner" | "local" }> {
      const selection = burstParams(effort, options);
      const requestId = options.requestId ?? makeId();
      const params = { ...selection, task: options.task, requestId };
      let didUseLocal = false;
      try {
        // Keep source information even if the optional private worker loses its reply.
        const receipt = await dispatch("burst.create", params, signal, { timeoutMs: BURST_REPLY_TIMEOUT_MS }, () => { didUseLocal = true; });
        if (receipt?.requestId !== requestId || receipt.effort !== effort) throw Error("Unmatched receipt");
        return { receipt, via: didUseLocal ? "local" : "owner" };
      } catch (error) {
        if (denied(error) || !didUseLocal && signal?.aborted && notDispatched(error)) throw error;
        // Nothing was sent, so the burst definitely did not start. No other executor may launch it.
        if (!didUseLocal && notDispatched(error)) return { via: "owner", receipt: {
          phase: "failed", effort, requestId, message: notSentMessage(error as EngineError),
        } };
        return { via: didUseLocal ? "local" : "owner", receipt: {
          phase: "uncertain", effort, requestId, message: "The engine did not confirm the burst. Check the Board for this request.",
        } };
      }
    },
    async lookup(effort: string, requestId: string, signal?: AbortSignal) {
      const result = await dispatch("operation.lookup", { effort, requestId }, signal);
      if (result && (result.operation !== "burst.create" || result.result?.effort !== effort || result.result.requestId !== requestId))
        throw Error("The engine returned a different burst receipt.");
      return result;
    },
    async provision<K extends ManagedProvisioning>(
      op: K, attempt: ProvisioningAttempt, prepare: () => Promise<Omit<EngineParams<K>, "requestId">>,
      formatProblem: (problem: Record<string, unknown>) => string = problem => String(problem.message), signal?: AbortSignal,
    ): Promise<ProvisionedEffort> {
      const { id: requestId, sealed } = attempt;
      const uncertain = (cause?: unknown) => {
        const next = attempt.canResume === false ? "Check the Board for this request" : "Retry the same action to check its receipt";
        return Error("Effort has not confirmed this setup request. " + next + " (" + requestId + ").", { cause });
      };
      let result: ProvisioningReceipt | null;
      let launched = false;
      try {
        if (sealed) {
          // A missing receipt cannot prove the original request had no side effects.
          if (attempt.canResume === false) throw uncertain();
          result = await dispatch("provisioning.resume", { requestId }, signal);
        } else {
          const prepared = await prepare();
          signal?.throwIfAborted();
          attempt.seal(prepared);
          launched = true;
          result = await dispatch(op, { ...prepared, requestId } as EngineParams<K>, signal, { timeoutMs: PROVISIONING_REPLY_TIMEOUT_MS });
        }
      } catch (error) {
        if (!sealed && (!launched || denied(error) || notDispatched(error))) {
          attempt.forget();
          throw error;
        }
        throw uncertain(error);
      }
      // The typed transport validates the result shape. The workflow checks identity and disposition.
      if (!result || result.requestId !== requestId || result.operation !== op) throw uncertain();
      if (result.phase === "complete") {
        attempt.forget();
        return result.effort;
      }
      if (result.phase === "failed") {
        attempt.forget();
        throw Error(result.problem ? formatProblem(result.problem) : result.message);
      }
      // An in-progress reply can come from a busy request lock before the owner checks the fingerprint.
      if (!sealed && result.phase === "uncertain") {
        try { attempt.confirm?.(); } catch { /* Leave recovery sealed if the attestation cannot be saved. */ }
      }
      // A structured problem (for example a project lead whose harness exited) still guides recovery. The request stays
      // sealed so a retry reconciles the same ID.
      if (result.problem) throw Error(formatProblem(result.problem), { cause: uncertain() });
      throw uncertain();
    },
  };
}
