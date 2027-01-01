import { EngineError } from "../shared/engineProtocol.ts";
import type { WorkExpectation } from "../shared/reviewActions.ts";
import { canonicalCheckoutPath } from "./checkoutRuntime.ts";
import { workRound, type Bag } from "./core.ts";
import { topLevel } from "./gitinfo.ts";

/** A clear no, before anything was recorded or sent. Every other failure reaches the client as `operation_failed`. */
export const refused = (message: string) => new EngineError("invalid_request", message);

export function workCheckout(path: string | null | undefined): string | null {
  return path ? canonicalCheckoutPath(topLevel(path) || path) : null;
}

export function validateWorkExpectation(st: Bag, block: Bag, checkout: string | null, expected: WorkExpectation) {
  if (expected.expectedRound !== undefined && expected.expectedRound !== workRound(st, block.id).number)
    throw refused(block.name + " has new work. Review the current round first.");
  if (expected.expectedCheckout !== undefined && workCheckout(expected.expectedCheckout) !== checkout)
    throw refused(block.name + "'s checkout changed. Check the Board and try again.");
}
