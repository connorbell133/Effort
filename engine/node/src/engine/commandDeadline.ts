import { AsyncLocalStorage } from "node:async_hooks";

const deadline = new AsyncLocalStorage<number>();

export function withCommandDeadline<T>(at: number, run: () => T): T {
  return deadline.run(at, run);
}

/** Preserve standalone command limits and bound each subprocess by the remaining worker budget. */
export function commandTimeout(timeout?: number): { timeout?: number; killSignal?: NodeJS.Signals } {
  const at = deadline.getStore();
  if (at === undefined) return timeout === undefined ? {} : { timeout };
  const remaining = at - Date.now();
  if (remaining <= 0) throw Error("The engine's preflight deadline expired.");
  return { timeout: Math.min(timeout ?? remaining, remaining), killSignal: "SIGKILL" };
}
