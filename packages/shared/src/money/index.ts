/**
 * @propfirm/shared - Money & Currency Domain Types
 * Placeholder for high-precision monetary structures.
 * Financial truth uses PostgreSQL NUMERIC and Decimal precision representation.
 */

export type CurrencyCode =
  "USD" | "EUR" | "GBP" | "JPY" | "CAD" | "AUD" | "CHF";

export interface MonetaryAmount {
  readonly amount: string; // Exact string representation to prevent IEEE-754 float precision loss
  readonly currency: CurrencyCode;
  readonly scale: number;
}

export interface BalanceBreakdown {
  readonly startingBalance: MonetaryAmount;
  readonly currentEquity: MonetaryAmount;
  readonly unrealizedPnl: MonetaryAmount;
  readonly realizedPnl: MonetaryAmount;
  readonly floatingDrawdownPercent: number;
}
