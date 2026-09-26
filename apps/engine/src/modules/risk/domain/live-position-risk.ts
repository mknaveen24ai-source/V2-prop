import { decimalFromString, decimalToString, type DecimalValue } from "@propfirm/shared/decimal";
import { symbolSpecification, usdConversionForCurrency } from "@propfirm/shared/trading";
import type { HydratedPosition, HydratedTradingAccount } from "../../runtime/domain/index.js";

export interface AuthoritativeRiskQuote {
  readonly symbol: string;
  readonly bid: string;
  readonly ask: string;
}

export interface LiveAccountRiskSnapshot {
  readonly floatingPnl: string;
  readonly equity: string;
  readonly usedMargin: string;
  readonly freeMargin: string;
}

export type LiveRiskCalculationErrorCode =
  "QUOTE_UNAVAILABLE" | "INVALID_QUOTE" | "INVALID_POSITION" | "REQUIRED_MARGIN_UNAVAILABLE";

export class LiveRiskCalculationError extends Error {
  override readonly name = "LiveRiskCalculationError";

  constructor(
    readonly code: LiveRiskCalculationErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

interface DecimalConstructor {
  new (value: string): DecimalValue;
  clone(options: { precision: number }): DecimalConstructor;
}

const Decimal = decimalFromString("0").constructor as unknown as DecimalConstructor;
// All durable inputs are numeric(24,8). This local clone keeps intermediate FX
// division precise without mutating the process-wide Decimal configuration.
const RiskDecimal = Decimal.clone({ precision: 128 });

function amount(value: string, field: string): DecimalValue {
  try {
    decimalFromString(value);
    return new RiskDecimal(value);
  } catch (error: unknown) {
    throw new LiveRiskCalculationError(
      "INVALID_POSITION",
      `${field} must be a canonical finite decimal string`,
      { cause: error },
    );
  }
}

function quoteFor(
  symbol: string,
  resolveQuote: (symbol: string) => AuthoritativeRiskQuote,
): AuthoritativeRiskQuote {
  let quote: AuthoritativeRiskQuote;
  try {
    quote = resolveQuote(symbol);
  } catch (error: unknown) {
    throw new LiveRiskCalculationError(
      "QUOTE_UNAVAILABLE",
      `Authoritative quote is unavailable for ${symbol}`,
      { cause: error },
    );
  }
  try {
    const bid = amount(quote.bid, `${symbol}.bid`);
    const ask = amount(quote.ask, `${symbol}.ask`);
    if (quote.symbol !== symbol || !bid.greaterThan(0) || ask.lessThan(bid)) throw new Error();
  } catch (error: unknown) {
    if (error instanceof LiveRiskCalculationError) {
      throw new LiveRiskCalculationError("INVALID_QUOTE", `Invalid quote for ${symbol}`, {
        cause: error,
      });
    }
    throw new LiveRiskCalculationError("INVALID_QUOTE", `Invalid quote for ${symbol}`, {
      cause: error,
    });
  }
  return quote;
}

function convertProfitToUsd(
  profit: DecimalValue,
  currency: string,
  resolveQuote: (symbol: string) => AuthoritativeRiskQuote,
): DecimalValue {
  const conversion = usdConversionForCurrency(currency);
  if (conversion === null) return profit;
  const quote = quoteFor(conversion.symbol, resolveQuote);
  if (conversion.inverse) {
    return profit.dividedBy(
      amount(profit.isNegative() ? quote.bid : quote.ask, `${conversion.symbol}.conversion`),
    );
  }
  return profit.times(
    amount(profit.isNegative() ? quote.ask : quote.bid, `${conversion.symbol}.conversion`),
  );
}

export function calculatePositionFloatingPnl(
  position: Pick<HydratedPosition, "symbol" | "side" | "openVolume" | "entryPrice">,
  resolveQuote: (symbol: string) => AuthoritativeRiskQuote,
): string {
  const specification = symbolSpecification(position.symbol);
  const quote = quoteFor(position.symbol, resolveQuote);
  const bid = amount(quote.bid, `${position.symbol}.bid`);
  const ask = amount(quote.ask, `${position.symbol}.ask`);
  const entryPrice = amount(position.entryPrice, "position.entryPrice");
  const openVolume = amount(position.openVolume, "position.openVolume");
  if (!entryPrice.greaterThan(0) || !openVolume.greaterThan(0)) {
    throw new LiveRiskCalculationError(
      "INVALID_POSITION",
      "Position entry price and open volume must be positive",
    );
  }

  const markPrice = position.side === "BUY" ? bid : ask;
  const movement =
    position.side === "BUY" ? markPrice.minus(entryPrice) : entryPrice.minus(markPrice);
  const quoteCurrencyProfit = movement
    .times(amount(specification.contractSize, "contractSize"))
    .times(openVolume);
  return decimalToString(
    convertProfitToUsd(quoteCurrencyProfit, specification.profitCurrency, resolveQuote),
  );
}

export function calculatePlannedLossAtStop(
  position: Pick<HydratedPosition, "symbol" | "side" | "openVolume" | "entryPrice">,
  stopLoss: string,
  resolveQuote: (symbol: string) => AuthoritativeRiskQuote,
): string {
  const entry = amount(position.entryPrice, "position.entryPrice");
  const stop = amount(stopLoss, "position.stopLoss");
  const protectsLoss = position.side === "BUY" ? stop.lessThan(entry) : stop.greaterThan(entry);
  if (!protectsLoss) {
    throw new LiveRiskCalculationError(
      "INVALID_POSITION",
      "Configured stop loss must protect the loss side of the entry",
    );
  }
  const pnl = calculatePositionFloatingPnl(position, (symbol) =>
    symbol === position.symbol ? { symbol, bid: stopLoss, ask: stopLoss } : resolveQuote(symbol),
  );
  const loss = decimalFromString(pnl).negated();
  if (!loss.isPositive()) {
    throw new LiveRiskCalculationError(
      "INVALID_POSITION",
      "Configured stop loss has no planned loss",
    );
  }
  return decimalToString(loss);
}

export function calculateLiveAccountRisk(
  account: Pick<HydratedTradingAccount, "balance" | "positions">,
  resolveQuote: (symbol: string) => AuthoritativeRiskQuote,
): LiveAccountRiskSnapshot {
  let floatingPnl = new RiskDecimal("0");
  let usedMargin = new RiskDecimal("0");
  for (const position of account.positions) {
    floatingPnl = floatingPnl.plus(calculatePositionFloatingPnl(position, resolveQuote));
    if (position.requiredMargin === null) {
      throw new LiveRiskCalculationError(
        "REQUIRED_MARGIN_UNAVAILABLE",
        `Opening required margin is unavailable for position ${position.id}`,
      );
    }
    const requiredMargin = amount(position.requiredMargin, "position.requiredMargin");
    if (!requiredMargin.greaterThan(0)) {
      throw new LiveRiskCalculationError(
        "REQUIRED_MARGIN_UNAVAILABLE",
        `Opening required margin is invalid for position ${position.id}`,
      );
    }
    const remainingFraction =
      position.initialVolume === undefined
        ? amount("1", "position.remainingFraction")
        : amount(position.openVolume, "position.openVolume").dividedBy(
            amount(position.initialVolume, "position.initialVolume"),
          );
    usedMargin = usedMargin.plus(requiredMargin.times(remainingFraction));
  }
  const equity = amount(account.balance, "account.balance").plus(floatingPnl);
  return Object.freeze({
    floatingPnl: decimalToString(floatingPnl),
    equity: decimalToString(equity),
    usedMargin: decimalToString(usedMargin),
    freeMargin: decimalToString(equity.minus(usedMargin)),
  });
}
