import { decimalFromString, decimalToString, type DecimalValue } from "@propfirm/shared/decimal";
import type { OrderSide } from "./order.js";

export interface ExecutionPricingInput {
  readonly providerBid: string;
  readonly providerAsk: string;
  readonly spreadMarkupPoints: string;
  readonly side: OrderSide;
  readonly adverseSlippagePoints: string;
  readonly limitPrice?: string;
}

export interface ExecutionPricing {
  readonly effectiveBid: string;
  readonly effectiveAsk: string;
  readonly baseExecutionPrice: string;
  readonly executionPrice: string;
}

export class ExecutionPricingValidationError extends Error {
  override readonly name = "ExecutionPricingValidationError";
}

export class LimitOrderUnmarketableError extends Error {
  override readonly name = "LimitOrderUnmarketableError";

  constructor() {
    super("LIMIT order is not marketable at the current effective price");
  }
}

type PricingDecimalConstructor = new (value: string) => DecimalValue;

interface DecimalCloneFactory {
  clone(config: Readonly<{ precision: number }>): PricingDecimalConstructor;
}

const decimalCloneFactory = decimalFromString("0").constructor as unknown as DecimalCloneFactory;

function exactPricingDecimal(values: readonly string[]): PricingDecimalConstructor {
  let maximumIntegerDigits = 1;
  let maximumFractionalDigits = 0;
  for (const value of values) {
    const unsignedValue = value.startsWith("-") ? value.slice(1) : value;
    const [integerPart = "0", fractionalPart = ""] = unsignedValue.split(".");
    maximumIntegerDigits = Math.max(maximumIntegerDigits, integerPart.length);
    maximumFractionalDigits = Math.max(maximumFractionalDigits, fractionalPart.length);
  }

  // Dividing by two can add one fractional digit, and adding the resulting
  // values can add one integer carry digit. numeric(24,8) inputs therefore
  // need at most 16 + 1 + 8 + 1 = 26 significant digits. Deriving the local
  // precision from the actual strings also preserves the wider canonical
  // decimal input range without mutating Decimal's global configuration.
  return decimalCloneFactory.clone({
    precision: maximumIntegerDigits + maximumFractionalDigits + 2,
  });
}

function positiveDecimal(value: string, field: string) {
  try {
    const decimal = decimalFromString(value);
    if (!decimal.greaterThan(0)) {
      throw new ExecutionPricingValidationError(`${field} must be positive`);
    }
    return decimalToString(decimal);
  } catch (error: unknown) {
    if (error instanceof ExecutionPricingValidationError) throw error;
    throw new ExecutionPricingValidationError(
      `${field} must be a canonical positive decimal string`,
    );
  }
}

function nonNegativeDecimal(value: string, field: string) {
  try {
    const decimal = decimalFromString(value);
    if (decimal.isNegative()) {
      throw new ExecutionPricingValidationError(`${field} must be non-negative`);
    }
    return decimalToString(decimal);
  } catch (error: unknown) {
    if (error instanceof ExecutionPricingValidationError) throw error;
    throw new ExecutionPricingValidationError(
      `${field} must be a canonical non-negative decimal string`,
    );
  }
}

/**
 * Derives exact executable market prices from an explicit provider quote.
 * Values named "Points" are already canonical price-unit amounts; this module
 * deliberately does not infer a symbol point or tick conversion.
 */
export function calculateExecutionPricing(input: ExecutionPricingInput): ExecutionPricing {
  const providerBidString = positiveDecimal(input.providerBid, "providerBid");
  const providerAskString = positiveDecimal(input.providerAsk, "providerAsk");
  const spreadMarkupString = nonNegativeDecimal(input.spreadMarkupPoints, "spreadMarkupPoints");
  const adverseSlippageString = nonNegativeDecimal(
    input.adverseSlippagePoints,
    "adverseSlippagePoints",
  );
  const PricingDecimal = exactPricingDecimal([
    providerBidString,
    providerAskString,
    spreadMarkupString,
    adverseSlippageString,
    ...(input.limitPrice === undefined ? [] : [positiveDecimal(input.limitPrice, "limitPrice")]),
  ]);
  const providerBid = new PricingDecimal(providerBidString);
  const providerAsk = new PricingDecimal(providerAskString);
  if (providerAsk.lessThan(providerBid)) {
    throw new ExecutionPricingValidationError(
      "providerAsk must be greater than or equal to providerBid",
    );
  }
  const spreadMarkup = new PricingDecimal(spreadMarkupString);
  const adverseSlippage = new PricingDecimal(adverseSlippageString);

  const halfMarkup = spreadMarkup.dividedBy(2);
  const effectiveBid = providerBid.minus(halfMarkup);
  const effectiveAsk = providerAsk.plus(halfMarkup);
  if (!effectiveBid.greaterThan(0)) {
    throw new ExecutionPricingValidationError(
      "spreadMarkupPoints produces a non-positive effectiveBid",
    );
  }
  const baseExecutionPrice = input.side === "BUY" ? effectiveAsk : effectiveBid;
  let executionPrice =
    input.side === "BUY"
      ? baseExecutionPrice.plus(adverseSlippage)
      : baseExecutionPrice.minus(adverseSlippage);
  if (input.limitPrice !== undefined) {
    const limit = new PricingDecimal(positiveDecimal(input.limitPrice, "limitPrice"));
    const worse = (value: DecimalValue) =>
      input.side === "BUY" ? value.greaterThan(limit) : value.lessThan(limit);
    if (worse(baseExecutionPrice)) throw new LimitOrderUnmarketableError();
    if (worse(executionPrice)) executionPrice = limit;
  }
  if (!executionPrice.greaterThan(0)) {
    throw new ExecutionPricingValidationError(
      "adverseSlippagePoints produces a non-positive executionPrice",
    );
  }

  return Object.freeze({
    effectiveBid: decimalToString(effectiveBid),
    effectiveAsk: decimalToString(effectiveAsk),
    baseExecutionPrice: decimalToString(baseExecutionPrice),
    executionPrice: decimalToString(executionPrice),
  });
}
