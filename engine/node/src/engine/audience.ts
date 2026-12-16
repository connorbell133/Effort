// Who reads what the engine says back: a person or agent at the CLI, whose words name flags and commands, or a person in
// the app, whose words name the app's own choices. A request says so in its envelope (`audience`, protocol v1); the
// rules are the same for both, only the wording differs (EFT-328).
import { AsyncLocalStorage } from "node:async_hooks";

export type Audience = "cli" | "app";

const current = new AsyncLocalStorage<Audience>();
// A worker or a private command serves one request: it takes that request's audience for its whole life.
let served: Audience | undefined;

/** The audience of the request being served: "cli" unless it said "app". */
export const audience = (): Audience => current.getStore() ?? served ?? "cli";

/** Run `work` for a request with this audience. */
export const withAudience = <T>(who: Audience | undefined, work: () => T): T => (who ? current.run(who, work) : work());

/** What a worker started for the request carries in its workerData, so the worker answers in the same words. */
export const audienceData = (): { audience?: "app" } => (audience() === "app" ? { audience: "app" } : {});

/** In a worker or private command: serve one request's audience, from its workerData or the caller's word. */
export function adoptAudience(data: unknown) {
  if (data && typeof data === "object" && (data as { audience?: unknown }).audience === "app") served = "app";
}

/** The words for the current audience. */
export const worded = (words: { cli: string; app: string }): string => words[audience()];
