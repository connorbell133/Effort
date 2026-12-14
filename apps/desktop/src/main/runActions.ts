import { randomUUID } from "node:crypto";
import { EngineError, type EngineParams, type EngineResult } from "@effort/client-ts";

type RunReceipt = EngineResult<"window.run">;
type RunAttempt = { request: () => Promise<unknown>; inFlight?: Promise<string> };

export function createRunAction(bindRun: (params: EngineParams<"window.run">) => () => Promise<unknown>) {
  const unresolved = new Map<string, RunAttempt>();

  return function run(effort: string, block: string, cwd: string, command: string): Promise<string> {
    const scope = JSON.stringify([effort, block, command]);
    const prior = unresolved.get(scope);
    if (prior?.inFlight) return prior.inFlight;
    let request: RunAttempt;
    try {
      request = prior ?? { request: bindRun({ effort, block, command, requestId: randomUUID(), requireCwd: Boolean(cwd) }) };
    } catch (error) {
      return Promise.reject(error);
    }
    unresolved.set(scope, request);
    request.inFlight = Promise.resolve().then(async () => {
      let receipt: RunReceipt | null;
      try {
        receipt = await request.request() as RunReceipt | null;
      } catch (error) {
        const peerRefused = error instanceof Error && "code" in error && error.code === "peer_run_unavailable_before_dispatch";
        if (!prior && (peerRefused || (error instanceof EngineError && (!error.afterDispatch || error.code === "invalid_request"))))
          unresolved.delete(scope);
        if (error instanceof EngineError && (error.code === "disconnected_after_dispatch" || error.code === "timeout_after_dispatch"))
          throw Error("The host could not confirm whether the Rex window opened. Check the Board before trying again.", { cause: error });
        throw error;
      }
      if (receipt?.status === "in_progress" || receipt?.status === "uncertain") throw Error(receipt.message);
      if (receipt?.status !== "done" || typeof receipt.value?.block !== "string"
        || !/^block:[\w-]{1,64}(?:@[a-z0-9][a-z0-9-]{0,31})?$/.test(receipt.value.block)
        || typeof receipt.value.session !== "string" || !/^session:[\w-]{1,128}$/.test(receipt.value.session)
        || (receipt.value.window !== undefined &&
          (typeof receipt.value.window !== "string" || !/^window:[\w-]{1,64}$/.test(receipt.value.window))))
        throw Error("The host did not return a Run receipt. Check the Board before trying again.");
      unresolved.delete(scope);
      return receipt.value.block;
    }).finally(() => { request.inFlight = undefined; });
    return request.inFlight;
  };
}
