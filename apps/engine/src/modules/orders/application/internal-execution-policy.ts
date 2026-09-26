import { decimalFromString, type DecimalValue } from "@propfirm/shared/decimal";
import {
  assertCompetitionRuleSnapshot,
  type CompetitionRuleSnapshot,
} from "@propfirm/shared/competitions";
import type {
  HydratedExecutableOrder,
  HydratedTradingAccount,
} from "../../runtime/domain/index.js";
import { symbolSpecification, USD_CONVERSIONS } from "../domain/symbol-specification.js";
import {
  calculateExecutionPricing,
  LimitOrderUnmarketableError,
} from "../domain/execution-pricing.js";
import type {
  MarketExecutionMarketDataPort,
  MarketExecutionPolicyDecision,
  MarketExecutionPolicyPort,
  MarketExecutionQuote,
} from "./ports.js";

interface DecimalConstructor {
  new (value: string): DecimalValue;
  readonly ROUND_CEIL: 2;
  clone(options: { precision: number }): DecimalConstructor;
}
// Inputs are limited to numeric(24,8); 128 digits cover all products and conversions
// before the single explicit rounding at the storage boundary.
const Decimal = decimalFromString("0").constructor as unknown as DecimalConstructor;
const MarginDecimal = Decimal.clone({
  precision: 128,
});

function amount(value: string): DecimalValue {
  decimalFromString(value);
  if (!/^-?\d{1,16}(?:\.\d{1,8})?$/.test(value)) throw new Error("Value exceeds numeric(24,8)");
  return new MarginDecimal(value);
}

function validatedQuote(quote: MarketExecutionQuote, symbol: string): MarketExecutionQuote {
  if (
    quote.symbol !== symbol ||
    !amount(quote.bid).greaterThan(0) ||
    !amount(quote.ask).greaterThanOrEqualTo(quote.bid)
  )
    throw new Error("Invalid authoritative quote");
  return quote;
}

export function convertToUsd(
  value: DecimalValue,
  currency: string,
  quoteFor: (symbol: string) => MarketExecutionQuote,
): DecimalValue {
  if (currency === "USD") return value;
  const conversion = USD_CONVERSIONS[currency];
  if (conversion === undefined) throw new Error("Unsupported currency");
  const quote = validatedQuote(quoteFor(conversion.symbol), conversion.symbol);
  if (conversion.inverse)
    return value.dividedBy(amount(value.isNegative() ? quote.bid : quote.ask));
  return value.times(amount(value.isNegative() ? quote.ask : quote.bid));
}

export interface InternalExecutionConfiguration {
  readonly spreadMarkupPoints: string;
  readonly adverseSlippagePoints: string;
  readonly commission: string;
}

/** Applies the one authoritative rounding step at the numeric(24,8) boundary. */
export function quantizeRequiredMargin(requiredMargin: DecimalValue): string {
  if (!requiredMargin.isFinite() || !requiredMargin.greaterThan(0)) {
    throw new Error("Margin must be positive and finite");
  }
  return requiredMargin.toDecimalPlaces(8, MarginDecimal.ROUND_CEIL).toFixed(8);
}

export class InternalExecutionPolicy implements MarketExecutionPolicyPort {
  constructor(
    private readonly marketData: MarketExecutionMarketDataPort,
    private readonly configuration: InternalExecutionConfiguration,
  ) {}

  resolveMarketExecutionPolicy(
    account: HydratedTradingAccount,
    order: HydratedExecutableOrder,
    quote: MarketExecutionQuote,
  ): MarketExecutionPolicyDecision {
    try {
      if (account.currency !== "USD" || account.status !== "ACTIVE")
        throw new Error("Account cannot execute");
      const specification = symbolSpecification(order.symbol);
      const competitionRules =
        account.purpose === "COMPETITION"
          ? assertCompetitionRuleSnapshot(account.ruleSnapshot as CompetitionRuleSnapshot)
          : null;
      if (competitionRules !== null && !competitionRules.allowedSymbols.includes(order.symbol)) {
        throw new Error("Symbol is not enabled for this competition");
      }
      validatedQuote(quote, order.symbol);
      const volume = amount(order.requestedVolume);
      if (!volume.greaterThan(0)) throw new Error("Volume must be positive");
      if (competitionRules !== null && volume.greaterThan(amount(competitionRules.maxLotSize))) {
        throw new Error("Volume exceeds competition limit");
      }
      const pricing = calculateExecutionPricing({
        providerBid: quote.bid,
        providerAsk: quote.ask,
        side: order.side,
        spreadMarkupPoints: this.configuration.spreadMarkupPoints,
        adverseSlippagePoints: this.configuration.adverseSlippagePoints,
        ...(order.orderType === "LIMIT" ? { limitPrice: order.requestedPrice } : {}),
      });
      let notional = volume.times(specification.contractSize);
      if (specification.assetClass !== "FOREX")
        notional = notional.times(
          order.side === "BUY" ? pricing.effectiveAsk : pricing.effectiveBid,
        );
      // Reuse the execution quote if it is also the conversion quote. All other
      // conversion reads are synchronous and validated by the same market authority.
      const usd = convertToUsd(notional, specification.notionalCurrency, (symbol) =>
        symbol === order.symbol ? quote : this.marketData.requireTradableQuote(symbol),
      );
      const leverage =
        competitionRules === null
          ? new MarginDecimal(specification.leverage.toString())
          : amount(
              competitionRules.leverageByAssetClass[specification.assetClass] ??
                (() => {
                  throw new Error("Competition leverage is unavailable for asset class");
                })(),
            );
      const requiredMargin = quantizeRequiredMargin(usd.dividedBy(leverage));
      if (!amount(requiredMargin).greaterThan(0)) throw new Error("Margin must be positive");
      return {
        available: true,
        policy: {
          ...this.configuration,
          maxOpenPositions: competitionRules?.maxOpenPositions ?? null,
          hedgingRestricted: competitionRules !== null && !competitionRules.hedgingAllowed,
          requiredMargin,
        },
      };
    } catch (error: unknown) {
      if (error instanceof LimitOrderUnmarketableError) throw error;
      return { available: false, reason: "REQUIRED_MARGIN_UNAVAILABLE" };
    }
  }
}
