import type { BurstCreateReceipt, BurstParams, EngineParams } from "@effort/client-ts";

export const effort = "Fixture";
export const task = "Reproduce the launch outcome.";
export const parent = "block:predecessor";
export const started = { phase: "started", name: "Worker", block: "block:worker", label: "Worker", harness: "settled" } as const;

type Outcome<T> = T extends BurstCreateReceipt ? Omit<T, "effort" | "requestId"> : never;
export const burstCases = [
  {
    id: "immediate",
    options: { name: "Worker", profile: "Backend", repo: "/fixture/repo", base: "main", skills: ["effort"], without: ["review"] },
    result: started,
  },
  {
    id: "deferred",
    options: { name: "Worker", profile: "Backend", after: parent, parent },
    result: { phase: "queued", name: "Worker", queueId: "queue-fixture", after: parent, afterName: "Predecessor" },
  },
  {
    id: "failed",
    options: {},
    result: { phase: "failed", message: "The selected checkout is gone." },
  },
  {
    id: "uncertain-receipt",
    options: {},
    result: { phase: "uncertain", block: "block:worker", message: "Rex did not confirm the launch." },
  },
] satisfies { id: string; options: Partial<BurstParams>; result: Outcome<BurstCreateReceipt> }[];

export const dependentOverrides = [
  { repo: "/fixture/repo" },
  { dir: "/fixture/checkout" },
  { base: "main" },
] satisfies Partial<EngineParams<"burst.check">>[];

export const dependentError = "A dependent burst uses the preceding burst's checkout.";
export const lostReplyError = "The engine did not confirm the burst. Check the Board for this request.";

export const provisioning = {
  effort: { host: "local", name: effort, session: effort, path: "/fixture/state/efforts/Fixture.json", orchestrator: "block:lead" },
  deadline: 665_000,
} as const;
