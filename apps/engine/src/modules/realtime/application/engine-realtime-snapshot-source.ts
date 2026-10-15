import type { AcceptedQuote } from "../../market-data/domain/index.js";
import { pnlDependencySymbols } from "@propfirm/shared/trading";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import type { TraderRealtimeRiskFreshness } from "../domain/index.js";
import type { TraderRealtimeStateSourcePort, TraderRealtimeRuntimePort } from "./ports.js";

export interface RealtimeSnapshotMarketDataPort {
  latestAcceptedQuote(symbol: string): AcceptedQuote | undefined;
  requireTradableQuote(symbol: string): AcceptedQuote;
}

export class EngineRealtimeSnapshotSource implements TraderRealtimeStateSourcePort {
  constructor(
    private readonly runtime: TraderRealtimeRuntimePort,
    private readonly marketData: RealtimeSnapshotMarketDataPort,
  ) {}

  account(accountId: string): HydratedTradingAccount | undefined {
    return this.runtime.hotState?.getAccount(accountId);
  }

  riskFreshness(accountId: string): TraderRealtimeRiskFreshness {
    const account = this.account(accountId);
    if (account === undefined)
      return Object.freeze({ riskAvailability: "UNAVAILABLE", riskAsOf: null });
    const unavailable = (): TraderRealtimeRiskFreshness =>
      Object.freeze({ riskAvailability: "UNAVAILABLE", riskAsOf: account.riskAsOf });
    if (
      !this.runtime.status().ready ||
      this.runtime.isAccountQuarantined?.(accountId) === true ||
      account.riskAvailability !== "AVAILABLE" ||
      account.riskAsOf === null
    ) {
      return unavailable();
    }
    try {
      const dependencies = new Set(
        account.positions.flatMap((position) => pnlDependencySymbols(position.symbol)),
      );
      for (const symbol of dependencies) this.marketData.requireTradableQuote(symbol);
    } catch {
      return unavailable();
    }
    return Object.freeze({ riskAvailability: "AVAILABLE", riskAsOf: account.riskAsOf });
  }

  latestQuote(symbol: string): AcceptedQuote | undefined {
    return this.marketData.latestAcceptedQuote(symbol);
  }
}
