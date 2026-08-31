import { commerceError } from "./commerce-domain.js";

export const ABSOLUTE_CHECKOUT_QUANTITY_MAX = 10;

export interface CheckoutCapacityFacts {
  readonly challengeCap: number;
  readonly fundedCap: number;
  readonly openChallengeCount: number;
  readonly reservedChallengeSlots: number;
  readonly activeFundedCount: number;
}

export function maxPurchasableNow(facts: CheckoutCapacityFacts): number {
  const availableChallengeSlots = Math.max(
    0,
    facts.challengeCap - facts.openChallengeCount - facts.reservedChallengeSlots,
  );
  const availableFundedSlots = Math.max(0, facts.fundedCap - facts.activeFundedCount);
  return Math.min(ABSOLUTE_CHECKOUT_QUANTITY_MAX, availableChallengeSlots, availableFundedSlots);
}

export function assertCheckoutCapacity(quantity: number, facts: CheckoutCapacityFacts): void {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > ABSOLUTE_CHECKOUT_QUANTITY_MAX) {
    throw commerceError(
      "CHECKOUT_QUANTITY_INVALID",
      "Checkout quantity must be an integer from 1 to 10",
    );
  }
  if (quantity > maxPurchasableNow(facts)) {
    throw commerceError(
      "ACCOUNT_CAPACITY_EXCEEDED",
      "Requested quantity exceeds current account capacity",
    );
  }
}
