import { decimalFromString } from "@propfirm/shared/decimal";
import type { OrderSide, OrderType } from "./order.js";

export interface PendingTriggerQuote {
  readonly bid: string;
  readonly ask: string;
}

export interface PendingTriggerInput {
  readonly orderType: Exclude<OrderType, "MARKET">;
  readonly side: OrderSide;
  readonly requestedPrice: string;
  readonly currentQuote: PendingTriggerQuote;
  readonly previousQuote?: PendingTriggerQuote;
}

export class PendingTriggerValidationError extends Error {
  override readonly name = "PendingTriggerValidationError";
}

function positiveDecimal(value: string, field: string) {
  try {
    const decimal = decimalFromString(value);
    if (!decimal.greaterThan(0)) {
      throw new PendingTriggerValidationError(`${field} must be positive`);
    }
    return decimal;
  } catch (error: unknown) {
    if (error instanceof PendingTriggerValidationError) throw error;
    throw new PendingTriggerValidationError(`${field} must be a canonical positive decimal string`);
  }
}

function parsedInput(input: PendingTriggerInput) {
  const requestedPrice = positiveDecimal(input.requestedPrice, "requestedPrice");
  const currentBid = positiveDecimal(input.currentQuote.bid, "currentQuote.bid");
  const currentAsk = positiveDecimal(input.currentQuote.ask, "currentQuote.ask");
  if (currentAsk.lessThan(currentBid)) {
    throw new PendingTriggerValidationError(
      "currentQuote.ask must be greater than or equal to currentQuote.bid",
    );
  }
  if (input.previousQuote === undefined) {
    return {
      requestedPrice,
      currentBid,
      currentAsk,
      previousBid: undefined,
      previousAsk: undefined,
    };
  }
  const previousBid = positiveDecimal(input.previousQuote.bid, "previousQuote.bid");
  const previousAsk = positiveDecimal(input.previousQuote.ask, "previousQuote.ask");
  if (previousAsk.lessThan(previousBid)) {
    throw new PendingTriggerValidationError(
      "previousQuote.ask must be greater than or equal to previousQuote.bid",
    );
  }
  return { requestedPrice, currentBid, currentAsk, previousBid, previousAsk };
}

/** Returns whether the current executable side is at or beyond the order threshold. */
export function isPendingOrderTriggered(input: PendingTriggerInput): boolean {
  const { requestedPrice, currentBid, currentAsk } = parsedInput(input);
  if (input.orderType === "LIMIT") {
    return input.side === "BUY"
      ? currentAsk.lessThanOrEqualTo(requestedPrice)
      : currentBid.greaterThanOrEqualTo(requestedPrice);
  }
  return input.side === "BUY"
    ? currentAsk.greaterThanOrEqualTo(requestedPrice)
    : currentBid.lessThanOrEqualTo(requestedPrice);
}

/**
 * Detects a threshold crossing. With no prior quote, a currently triggered
 * order is eligible so fresh recovery/startup evaluation does not miss it.
 */
export function hasPendingOrderCrossedTrigger(input: PendingTriggerInput): boolean {
  const { requestedPrice, currentBid, currentAsk, previousBid, previousAsk } = parsedInput(input);
  if (previousBid === undefined || previousAsk === undefined) {
    return isPendingOrderTriggered(input);
  }
  if (input.orderType === "LIMIT") {
    return input.side === "BUY"
      ? previousAsk.greaterThan(requestedPrice) && currentAsk.lessThanOrEqualTo(requestedPrice)
      : previousBid.lessThan(requestedPrice) && currentBid.greaterThanOrEqualTo(requestedPrice);
  }
  return input.side === "BUY"
    ? previousAsk.lessThan(requestedPrice) && currentAsk.greaterThanOrEqualTo(requestedPrice)
    : previousBid.greaterThan(requestedPrice) && currentBid.lessThanOrEqualTo(requestedPrice);
}
