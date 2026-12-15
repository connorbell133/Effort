export interface WorkExpectation {
  expectedRound?: number;
  expectedCheckout?: string | null;
}

export interface QueueExpectation {
  expectedQueueId?: string;
  expectedAfter?: string;
  expectedCheckout?: string | null;
}

export type VerdictExpectation = WorkExpectation & { expectedDone?: string | null; expectedAvailability?: "live" | "recorded" };
export type ReviewSelection = Required<Pick<VerdictExpectation, "expectedRound" | "expectedCheckout" | "expectedAvailability" | "expectedDone">> & { block: string };
export type DeferExpectation = WorkExpectation & { expectedPredecessor?: string; expectedPredecessorQueueId?: string | null };
export type DeferSelection = Required<DeferExpectation> & { block: string };
type VerdictArgs = { block: string; text: string } & VerdictExpectation;
type QueuedArgs = { name: string } & QueueExpectation;
interface ReviewArguments {
  "verdict.accept": VerdictArgs;
  "verdict.reject": VerdictArgs;
  "queue.defer": { block: string; after: string; preserve?: boolean } & DeferExpectation;
  "queue.start": QueuedArgs;
  "queue.cancel": QueuedArgs;
  "queue.move": QueuedArgs & { position: number; json?: boolean };
}

export type ReviewOperation = keyof ReviewArguments;
export type ReviewAction = { [O in ReviewOperation]: { op: O } & ReviewArguments[O] }[ReviewOperation];

export interface ReviewCaller {
  callerBlock?: string;
  by?: string;
}

export type ReviewParams<O extends ReviewOperation> = ReviewArguments[O] & ReviewCaller & { effort: string };

export type ReviewRequest = {
  [O in ReviewOperation]: { op: O; params: ReviewParams<O> }
}[ReviewOperation];

export const isReviewOperation = (value: string): value is ReviewOperation =>
  ["verdict.accept", "verdict.reject", "queue.defer", "queue.start", "queue.cancel", "queue.move"].includes(value);
