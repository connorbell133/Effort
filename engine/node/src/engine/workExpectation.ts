import type { WorkExpectation } from "../shared/reviewActions.ts";
import { canonicalCheckoutPath } from "./checkoutRuntime.ts";
import { workRound, type Bag } from "./core.ts";
import { topLevel } from "./gitinfo.ts";

export function workCheckout(path: string | null | undefined): string | null {
  return path ? canonicalCheckoutPath(topLevel(path) || path) : null;
}

export function validateWorkExpectation(st: Bag, block: Bag, checkout: string | null, expected: WorkExpectation) {
  if (expected.expectedRound !== undefined && expected.expectedRound !== workRound(st, block.id).number)
    throw Error(block.name + " has new work. Review the current round first.");
  if (expected.expectedCheckout !== undefined && workCheckout(expected.expectedCheckout) !== checkout)
    throw Error(block.name + "'s checkout changed. Check the Board and try again.");
}
