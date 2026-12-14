import type { BurstCreateReceipt, BurstParams, EngineParams } from "@effort/client-ts";

export const effort = "Fixture";
export const task = "Reproduce the launch outcome.";
export const parent = "block:predecessor";
export const started = { phase: "started", name: "Worker", block: "block:worker", label: "Worker", harness: "settled" } as const;
export const followUp = "https://linear.app/connorbell/issue/EFT-230";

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

export const dependentErrors = {
  desktop: "A dependent burst uses the preceding burst's checkout.",
  gateway: "A burst after another block uses that block's checkout.",
};

export const lostReplyErrors = {
  desktop: "The connection ended before the host confirmed the burst. Check the Board and Rex for this request.",
  gateway: "The connection ended before the host confirmed the burst. Check the Board for this request.",
};

export const provisioning = {
  project: '["local","/fixture/project"]',
  effort: { host: "local", name: effort, session: effort, path: "/fixture/state/efforts/Fixture.json", orchestrator: "block:lead" },
  deadlines: { desktop: 665_000, gateway: 660_000 },
} as const;
