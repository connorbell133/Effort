export interface WorkExpectation {
  expectedRound?: number;
  expectedCheckout?: string | null;
}

export interface QueueExpectation {
  expectedQueueId?: string;
  expectedAfter?: string;
  expectedCheckout?: string | null;
}

export type ReviewAction = (
  | ({ op: "verdict.accept" | "verdict.reject"; block: string; text: string } & WorkExpectation)
  | ({ op: "queue.defer"; block: string; after: string; preserve?: boolean } & WorkExpectation)
  | ({ op: "queue.start" | "queue.cancel"; name: string } & QueueExpectation)
  | ({ op: "queue.move"; name: string; position: number; json?: boolean } & QueueExpectation)
);

export type ReviewOperation = ReviewAction["op"];

export interface ReviewCaller {
  callerBlock?: string;
  by?: string;
}

type Params<A> = A extends { op: ReviewOperation } ? Omit<A, "op"> & ReviewCaller & { effort: string } : never;
export type ReviewParams<O extends ReviewOperation> = Params<ExtractReviewAction<O>>;
type ExtractReviewAction<O extends ReviewOperation, A = ReviewAction> = A extends { op: ReviewOperation }
  ? O extends A["op"] ? A : never
  : never;

export type ReviewRequest = {
  [O in ReviewOperation]: { op: O; params: ReviewParams<O> }
}[ReviewOperation];

export const isReviewOperation = (value: string): value is ReviewOperation =>
  ["verdict.accept", "verdict.reject", "queue.defer", "queue.start", "queue.cancel", "queue.move"].includes(value);
